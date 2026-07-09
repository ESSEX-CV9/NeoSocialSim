import path from 'node:path';
import { rmSync, mkdirSync, writeFileSync } from 'node:fs';
import Database from 'better-sqlite3';
import type { InventoryPackageNode, NpcProfile, TopicDossier } from '@socialsim/shared';
import { loadConfig } from '../config.js';
import { TuningService } from '../tuning/tuning-service.js';
import { EntityRegistry } from '../ecs/entity-registry.js';
import type { Entity, TickContext } from '../ecs/types.js';
import type { ApiClient } from '../api-client.js';
import { NpcStateStore } from '../state/npc-state-store.js';
import { TraceSink } from '../trace/trace-sink.js';
import { WorldRuntime } from './sm/world-runtime.js';
import { DEFAULT_FACTION_RIVALS } from './sm/faction-rivals.js';
import { TopicRegistry, allowedStancesFor, pickPostTopic, stancesForAccount, topicRelationOf, type TopicInfo } from './sm/topic-registry.js';
import { buildCast } from './sm/cast.js';
import { buildBatchUserMessage } from '../agents/batch.js';
import { buildReplyBatchUserMessage } from '../agents/reply-batch.js';
import { relevance } from './sm/intent.js';
import type { WorldPost } from './sm/world-view.js';
import type { EngineCtx } from './sm/engine-ctx.js';
import type { ContentSource, RenderedContent } from '../content-source/types.js';
import { ContentRouter } from '../content-source/router.js';
import { InventoryContentSource } from '../content-source/inventory-content-source.js';
import { PackagePublisher, flattenPackage } from './package-publisher.js';
import { AmbientRoster } from '../ambient/ambient-roster.js';
import fs from 'node:fs';

/**
 * 库存消费与发布冒烟（v2 主人执行，设计 m5-content-production.md §4/§6；自带 fixture 现写现清）：
 *  A 话题注册表（词汇桥）——两源、fan/rival/passerby/none 关系、立场门、relevance、pickPostTopic；
 *  B 一次性与货架——leasable 只回未用条目、consumeInventory 即刻退役、立场过滤；
 *  C 库存内容来源（主人执行拉取）——只领自己名下条目、一次性、回复不走库存、旧无主条目永不被领；
 *  D router——half_llm 机制级不碰库存（常规/降级/回罐头帖都不领；silent 产不出即跳过）；
 *  E 打包发布器（绑定执行）——各楼按生成时角色表发出、op=楼主再发言、同人多楼合法、当事人现造专属号、
 *    主人失踪现造顶上、v2 前无主旧打包作废、僵尸话题清队列、审计带说话人。
 * 跑：npm run smoke:consume -w @socialsim/simulator
 */

let passed = 0, failed = 0;
function ok(cond: boolean, msg: string): void {
  if (cond) { passed++; console.log(`  PASS ${msg}`); }
  else { failed++; console.error(`  FAIL ${msg}`); }
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

class FakeApi {
  posts: Array<{ token: string; text: string; replyToId?: string }> = [];
  minted: Array<{ id: number; handle: string }> = [];
  private nextId = 900;
  createPost(token: string, text: string, replyToId?: string): Promise<{ id: string }> {
    this.posts.push({ token, text, ...(replyToId !== undefined ? { replyToId } : {}) });
    return Promise.resolve({ id: `p${this.posts.length}` });
  }
  getActiveTopics(): Promise<{ topics: unknown[] }> {
    return Promise.resolve({ topics: [{ id: 7, title: '新展宣布', description: '官宣阵容', tags: ['漫展'], heat: 0.9 }] });
  }
  // —— 氛围号名册用（建号 / 登录 / 搜图）——
  adminCreateUser(_ak: string, body: { handle: string; displayName: string }): Promise<{ id: number; handle: string; displayName: string; password: string }> {
    const id = this.nextId++;
    this.minted.push({ id, handle: body.handle });
    return Promise.resolve({ id, handle: body.handle, displayName: body.displayName, password: 'x' });
  }
  adminLoginAs(_ak: string, userId: number): Promise<{ token: string; userId: number; handle: string; displayName: string }> {
    return Promise.resolve({ token: `amb:${userId}`, userId, handle: `h${userId}`, displayName: `d${userId}` });
  }
  searchMedia(): Promise<{ results: unknown[] }> {
    return Promise.resolve({ results: [] }); // 无图 → 头像回落默认（不阻塞）
  }
}

const cfg = loadConfig();
const dataDir = cfg.dataDir;
const WORLD = 'consume-smoke';
const worldDir = path.join(dataDir, 'worlds', WORLD);
rmSync(worldDir, { recursive: true, force: true });
mkdirSync(worldDir, { recursive: true });
function writeTopic(name: string, dossier: Record<string, unknown>): void {
  const dir = path.join(worldDir, 'topics', name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'dossier.json'), JSON.stringify({ lifespan: 'evergreen', ...dossier }), 'utf-8');
}
writeTopic('出cos日常', { background: 'coser 圈日常', audience: ['coser', '漫展'], keywords: ['出cos', '漫展'] });
writeTopic('产品对线', { background: '鸣潮玩家的阵地', audience: ['鸣潮'] });
writeTopic('无主话题', { background: '作者忘了写受众' });
writeFileSync(path.join(worldDir, 'tuning.json'), JSON.stringify({
  inventory: {
    checkIntervalRealMs: 0,
    packageFloorGapSimMin: { min: 1, max: 2 },
    packageMaxConcurrent: 1,
  },
}), 'utf-8');

const tuning = new TuningService(dataDir);
tuning.load(WORLD);
let store = new NpcStateStore(dataDir, tuning);
store.setWorld(WORLD);
const trace = new TraceSink(dataDir);
trace.setWorld(WORLD);

const registry = new EntityRegistry();
function mk(userId: number, handle: string, drivingMode: NpcProfile['drivingMode'], opts?: { factions?: string[]; interests?: string[]; degradePolicy?: NpcProfile['degradePolicy'] }): Entity {
  const profile: NpcProfile = {
    userId, handle, drivingMode, degradePolicy: opts?.degradePolicy ?? 'degrade',
    alignment: { lawfulness: 0, morality: 0 },
    interests: opts?.interests ?? [], factions: opts?.factions ?? [], chronotype: 'balanced',
  };
  const e = registry.register({ userId: String(userId), displayName: handle, profile }, tuning);
  e.auth = { token: `tok:${userId}`, expiresAt: Date.now() + 3600_000 };
  return e;
}
const fan = mk(9601, 'fan_s', 'pure_sim', { factions: ['coser'], interests: ['coser'] });
const passerby = mk(9602, 'walker_s', 'pure_sim', { interests: ['漫展'] });
const rivalFan = mk(9603, 'genshin_s', 'pure_sim', { factions: ['原神'], interests: ['原神'] }); // 原神 与 鸣潮 互为对家
const outsider = mk(9604, 'faraway_s', 'pure_sim', { interests: ['钓鱼'] });
const half = mk(9605, 'half_h', 'half_llm', { factions: ['coser'], interests: ['coser'] });
const halfSilent = mk(9606, 'quiet_h', 'half_llm', { factions: ['coser'], interests: ['coser'], degradePolicy: 'silent' });

const NOW = Date.parse('2026-07-05T12:00:00');
const MIN = 60_000;
const rivals = DEFAULT_FACTION_RIVALS;

function post(over: Partial<WorldPost>): WorldPost {
  return { id: 'x1', authorId: '1', text: 't', shape: 'standalone', createdAt: NOW, rootId: 'x1', likeCount: 0, replyCount: 0, viewCount: 0, ...over };
}

async function run(): Promise<void> {
  console.log('A. 话题注册表（词汇桥）');
  const topics = new TopicRegistry(dataDir, new FakeApi() as unknown as ApiClient, 'tok', tuning);
  await topics.refresh();
  ok(topics.get('出cos日常')?.audience.join(',') === 'coser,漫展' && topics.get('出cos日常')?.lifespan === 'evergreen', 'A1 长青话题带受众词入表');
  const active = topics.get('新展宣布');
  ok(active?.lifespan === 'topical' && active.sourceTopicId === 7 && active.audience.join(',') === '漫展', 'A2 活跃话题以 tags 列为受众词');
  ok(topics.get('无主话题')?.audience.length === 0, 'A3 受众缺省为空（谁都不能领）');
  const cos = topics.get('出cos日常')!;
  const duixian = topics.get('产品对线')!;
  ok(topicRelationOf(cos, fan.profile.factions, fan.profile.interests, rivals) === 'fan', 'A4 自家圈子=fan');
  ok(topicRelationOf(cos, passerby.profile.factions, passerby.profile.interests, rivals) === 'passerby', 'A5 仅兴趣交集=passerby');
  ok(topicRelationOf(duixian, rivalFan.profile.factions, rivalFan.profile.interests, rivals) === 'rival', 'A6 受众词是我对家=rival');
  ok(topicRelationOf(cos, outsider.profile.factions, outsider.profile.interests, rivals) === 'none', 'A7 无交集=none');
  ok(allowedStancesFor('fan').join(',') === 'support,earnest,neutral' && allowedStancesFor('rival').join(',') === 'attack,mock'
    && allowedStancesFor('passerby').length === 5 && allowedStancesFor('none').length === 0, 'A8 立场门：自家不骂/对家只踩/路人随意/无关不发');
  const invPost = post({ scene: '出cos日常' });
  const relWith = relevance(fan, invPost, tuning, rivals, topics);
  const relWithout = relevance(fan, invPost, tuning, rivals);
  ok(relWith > relWithout, `A9 relevance 经受众词对上兴趣（${relWithout.toFixed(2)} → ${relWith.toFixed(2)}），库存帖刷得到`);

  // A10-14 LLM 帖打话题标记（v2 收紧口径，小修①）：信号=话题名+关键词，受众词不进信号集，平手热度优先。
  ok(pickPostTopic(topics, fan.profile.factions, fan.profile.interests, rivals, '随手发一条') === '出cos日常', 'A10 无文本信号→落作者主场(fan)话题');
  ok(pickPostTopic(topics, passerby.profile.factions, passerby.profile.interests, rivals, '各位coser看过来') === undefined, 'A11 受众词不算文本信号（撕逼帖不再被人群词标歪）');
  ok(pickPostTopic(topics, passerby.profile.factions, passerby.profile.interests, rivals, '今天去漫展玩') === '新展宣布', 'A11b 关键词平手时热度高者优先（活跃 0.9 > 长青 0.5）');
  ok(pickPostTopic(topics, passerby.profile.factions, passerby.profile.interests, rivals, '出cos真开心') === '出cos日常', 'A11c 独有关键词按信号标');
  ok(pickPostTopic(topics, passerby.profile.factions, passerby.profile.interests, rivals, '随手发一条') === undefined, 'A12 路人无信号无 fan 话题→不硬标');
  ok(pickPostTopic(topics, outsider.profile.factions, outsider.profile.interests, rivals, '钓鱼真好玩') === undefined, 'A13 无资格话题→不标');

  console.log('P. 话题档案：指定看法与资料块（docs/m5-topic-dossier.md）');
  const dossier: TopicDossier = {
    lifespan: 'evergreen',
    background: '新机发布的圈子背景介绍正文',
    voice: '圈内爱说真香',
    angles: [
      { name: '晒单', desc: '首发到手晒新机', weight: 3 },
      { name: '吐槽', desc: '吐槽价格', weight: 1 },
    ],
    viewpoints: [
      { name: '参数党', desc: '只看配置表', weight: 3, stances: ['earnest', 'support', 'neutral'] },
      { name: '等等党', desc: '永远劝人等降价', weight: 1, stances: ['mock', 'neutral'] },
    ],
    audience: ['数码'],
    pins: [
      { handle: 'fan_s', viewpoint: '等等党' },
      { handle: 'walker_s', viewpoint: null },
      { handle: 'genshin_s', viewpoint: '不存在的看法' },
    ],
  };
  const phone: TopicInfo = {
    name: '新机发布', audience: ['数码'], keywords: ['新机'], lifespan: 'evergreen', heat: 0.5,
    dossier, fewshot: [{ group: '晒单', examples: ['首发到手，真香'] }],
  };
  const p1 = stancesForAccount(phone, 'fan_s', fan.profile.factions, fan.profile.interests, rivals);
  ok(p1.pinned && p1.viewpoint === '等等党' && p1.stances.join(',') === 'mock,neutral', 'P1 指定看法：态度集=该看法允许集');
  const p2 = stancesForAccount(phone, 'walker_s', passerby.profile.factions, passerby.profile.interests, rivals);
  ok(p2.pinned && p2.stances.length === 0, 'P2 指定不聊：一个字不发');
  const p3 = stancesForAccount(phone, 'genshin_s', rivalFan.profile.factions, rivalFan.profile.interests, rivals);
  ok(!p3.pinned && p3.stances.length === 0, 'P3 指定的看法名查不到：回落自动推断（无关=不发言）');
  // P4 点名即资格 + 优先排入：fan_s 圈子与「数码」受众词无交集，仍进名单且带看法；walker_s 被指定不聊排除。
  const emptyRoster = { listForCast: () => [] } as unknown as AmbientRoster;
  const castP = buildCast({ topic: phone, language: 'zh', entities: [outsider, fan, passerby], roster: emptyRoster, rivals, tuning, simNow: NOW });
  ok(castP.length === 1 && castP[0]!.handle === 'fan_s' && castP[0]!.viewpoint === '等等党', 'P4 点名即资格、指定不聊排除、名单带看法');
  // P5 受众词空但有指定发言的账号：名单只含被指定者（谁都不能聊的例外=作者点名）。
  const emptyAud: TopicInfo = { ...phone, audience: [], dossier: { ...dossier, audience: [] } };
  const castP5 = buildCast({ topic: emptyAud, language: 'zh', entities: [outsider, fan], roster: emptyRoster, rivals, tuning, simNow: NOW });
  ok(castP5.length === 1 && castP5[0]!.handle === 'fan_s', 'P5 受众空+有点名：只有被指定者进名单');
  // P6 批量写手输入：档案资料块齐、态度比例按看法占比；话题例帖进块。
  const msgWith = buildBatchUserMessage(
    { mode: 'loose', topic: '新机发布', desc: dossier.background!, language: 'zh', posts: 3, cast: castP, dossier, topicFewshot: phone.fewshot! },
    tuning,
  );
  ok(msgWith.includes('<angles>') && msgWith.includes('<viewpoints>') && msgWith.includes('<voice>') && msgWith.includes('<topic_examples>'), 'P6 资料块（角度/看法/说话习惯/话题例帖）进输入');
  ok(msgWith.includes('参数党 ≈ 75%') && msgWith.includes('等等党 ≈ 25%'), 'P7 态度比例按看法占比出');
  ok(msgWith.includes('viewpoint: 等等党'), 'P8 名单行标注被指定的看法');
  // P9 无档案话题回落全局态度比例（inventory.stanceMix）。
  const msgPlain = buildBatchUserMessage(
    { mode: 'loose', topic: '出cos日常', desc: '日常', language: 'zh', posts: 3, cast: castP },
    tuning,
  );
  ok(!msgPlain.includes('<angles>') && /attack ≈ \d+%/.test(msgPlain), 'P9 无档案：无资料块、回落全局配比');
  // P10 现写批话题资料块：有档案给 <topics>，没有不给。
  const job = { speakerLine: 'x (@x)', parentText: 'a：「b」', stance: 'neutral' as const, topic: '新机发布', language: 'Chinese' };
  const rMsgWith = buildReplyBatchUserMessage([job], [{ topic: '新机发布', notes: '新机发布的圈子背景介绍正文' }]);
  const rMsgWithout = buildReplyBatchUserMessage([job]);
  ok(rMsgWith.includes('<topics>') && rMsgWith.includes('圈子背景介绍正文') && !rMsgWithout.includes('<topics>'), 'P10 现写批带话题资料块（有档案才给）');

  console.log('B. 一次性与货架');
  store.insertInventoryItems([
    { kind: 'loose', lifespan: 'evergreen', topic: '出cos日常', shape: 'reply', stance: 'support', text: '太强了蹲返图' },
    { kind: 'loose', lifespan: 'evergreen', topic: '出cos日常', shape: 'reply', stance: 'neutral', text: '路过看看' },
  ], NOW);
  const leasableSupport = store.listLeasableInventory('出cos日常', 'reply', ['support', 'earnest']);
  ok(leasableSupport.length === 1 && leasableSupport[0]!.stance === 'support', 'B1 立场过滤：只回给定立场集合内的货');
  const bId = leasableSupport[0]!.id;
  store.consumeInventory(bId, NOW);
  ok(store.listLeasableInventory('出cos日常', 'reply', ['support', 'earnest']).length === 0, 'B2 条目一次性：消费即退役、永不复领');
  const consumedRow = store.listInventory({ topic: '出cos日常', shape: 'reply', includeRetired: true }).items.find((i) => i.id === bId);
  ok(consumedRow?.retired === true && consumedRow.usedCount === 1 && consumedRow.lastUsedAtSim === NOW, 'B3 消费记账（时刻+退役）');

  console.log('C. 库存内容来源（主人执行拉取：领自己名下条目）');
  store.insertInventoryItems([
    { kind: 'loose', lifespan: 'evergreen', topic: '出cos日常', shape: 'standalone', stance: 'support', text: '今天赶工假发有进展', ownerUserId: '9601', ownerHandle: 'fan_s' },
    { kind: 'loose', lifespan: 'evergreen', topic: '产品对线', shape: 'standalone', stance: 'earnest', text: '我自己名下的第二条', ownerUserId: '9601', ownerHandle: 'fan_s' },
    { kind: 'loose', lifespan: 'evergreen', topic: '出cos日常', shape: 'standalone', stance: 'neutral', text: '别人（册内号）名下的', ownerUserId: '55', ownerHandle: 'zhaoqi07' },
    { kind: 'loose', lifespan: 'evergreen', topic: '出cos日常', shape: 'standalone', stance: 'neutral', text: '旧无主条目' },
  ], NOW);
  const inv = new InventoryContentSource(store);
  const ctx = { tuning, store, simNow: NOW + 11 * MIN, log: () => {} } as unknown as EngineCtx;
  const c1 = await inv.render({ entity: fan, shape: 'standalone' }, ctx, mulberry32(1));
  ok(c1?.source === 'inventory' && c1.topic?.scene !== undefined && c1.scene === c1.topic.scene, 'C1 领到自己名下条目，帖带 topic{scene=话题名}（回复闭环的戳）');
  ok(['今天赶工假发有进展', '我自己名下的第二条'].includes(c1?.text ?? ''), 'C2 只领 owner=本人 的条目');
  const c2 = await inv.render({ entity: fan, shape: 'standalone' }, ctx, mulberry32(2));
  ok(c2 !== null && c2.text !== c1!.text, 'C3 一次性：再领是名下另一条（上一条已退役）');
  const c3 = await inv.render({ entity: fan, shape: 'standalone' }, ctx, mulberry32(3));
  ok(c3 === null, 'C4 名下领完即 null（别人名下/旧无主的条目永不被领）→ 落模板兜底');
  ok(await inv.render({ entity: outsider, shape: 'standalone' }, ctx, mulberry32(4)) === null, 'C5 名下无货的账号领不到');
  const cReply = await inv.render({ entity: passerby, shape: 'reply', intent: 'support', topic: { scene: '出cos日常', bindings: {} } }, ctx, mulberry32(5));
  ok(cReply === null, 'C6 回复不走库存（v2 点火现写；模板兜底归 router）');
  ok(store.listInventory({ topic: '出cos日常', shape: 'standalone' }).items.some((i) => i.ownerUserId === '55'), 'C7 别人名下条目原封不动');

  console.log('D. router：half_llm 机制级不碰库存');
  const calls: string[] = [];
  function stub(name: string, out: RenderedContent | null): ContentSource {
    return { render: () => { calls.push(name); return Promise.resolve(out); } };
  }
  const llmHit = stub('llm', { text: 'LLM 文', source: 'llm' });
  const llmNull = stub('llm', null);
  const poolHit = stub('pool', { text: '模板文', source: 'pool' });
  const invHit = stub('inv', { text: '库存文', source: 'inventory' });
  const dctx = { tuning } as unknown as EngineCtx;
  const rng0 = () => 0;
  calls.length = 0;
  const d1 = await new ContentRouter({ pool: poolHit, llm: llmHit, inventory: invHit }).render({ entity: half, shape: 'standalone' }, dctx, rng0);
  ok(d1?.source === 'llm' && !calls.includes('inv'), 'D1 半 LLM 常规：实时生成，库存实现在场也不询价');
  calls.length = 0;
  const d2 = await new ContentRouter({ pool: poolHit, llm: llmNull, inventory: invHit }).render({ entity: half, shape: 'standalone' }, dctx, rng0);
  ok(d2?.source === 'pool' && !calls.includes('inv'), 'D2 半 LLM degrade：产不出直接退模板池，降级链不含库存');
  calls.length = 0;
  const d3 = await new ContentRouter({ pool: poolHit, llm: llmNull, inventory: invHit }).render({ entity: halfSilent, shape: 'standalone' }, dctx, rng0);
  ok(d3 === null && !calls.includes('inv') && !calls.includes('pool'), 'D3 半 LLM silent：产不出即跳过，不碰库存不碰池');
  calls.length = 0;
  const d4 = await new ContentRouter({ pool: poolHit, llm: llmHit, inventory: invHit }).render({ entity: half, shape: 'reply', parentPost: post({ source: 'inventory' }) }, dctx, rng0);
  ok(d4?.source === 'llm' && !calls.includes('inv'), 'D4 回罐头帖也不领罐头（半 LLM 每个字实时写）');

  console.log('E. 打包发布器（绑定执行：角色表随树、发布不挑人）');
  const runtime = new WorldRuntime();
  const tickAt = (t: number, n: number): TickContext => ({ simTime: t, tickNumber: n, deltaMs: 1000 });
  const rosterFile = path.join(worldDir, 'ambient-roster.json');

  // 种子名册：三个册内号（seed0/seed1/seed2），角色表将点名它们。
  fs.writeFileSync(rosterFile, JSON.stringify({ entries: [0, 1, 2].map((i) => (
    { userId: String(700 + i), handle: `seed${i}`, displayName: `种子${i}`, language: 'zh', style: '中文梗名', usedCount: 0, lastUsedAtSim: 0, pro: [], anti: [], history: [] }
  )) }), 'utf-8');

  // 跑一个打包到完成：新建名册（读 roster 文件 + 重登）+ 发布器，逐 tick 推进跨过楼间隔。返回落点。
  async function runPackage(pk: InventoryPackageNode, topicName: string, emap: Map<string, Entity>, startSim: number): Promise<{ api: FakeApi; endSim: number }> {
    const api = new FakeApi();
    const roster = new AmbientRoster(dataDir, WORLD, api as unknown as ApiClient, 'ak', tuning, rivals);
    await roster.loadAndLogin();
    const pub = new PackagePublisher(api as unknown as ApiClient, tuning, store, trace, runtime, emap, topics, roster);
    store.insertInventoryItems([{ kind: 'package', lifespan: 'evergreen', topic: topicName, shape: 'standalone', stance: pk.stance, text: pk.text, pkg: pk }], startSim);
    let sim = startSim;
    for (let i = 0; i < 40 && (store.pickUnpublishedPackage() || store.listActivePublishPlans().length); i++) {
      await pub.update([], tickAt(sim, i));
      sim += 30 * MIN; // 跨过最大楼间隔，一 tick 推一楼
    }
    return { api, endSim: sim };
  }

  // E1 拍平带说话人。
  const pkg1: InventoryPackageNode = {
    text: '爆料：本地展定了', stance: 'earnest', speaker: 'seed0',
    replies: [
      { text: '啊啊啊真的假的', stance: 'support', speaker: 'seed1', replies: [{ text: '是真的，场地都租了', stance: 'earnest', op: true }] },
      { text: '再补一句：票别买贵了', stance: 'support', speaker: 'seed1' },
    ],
  };
  const flat = flattenPackage(pkg1);
  ok(flat.length === 4 && flat[0]!.speaker === 'seed0' && flat[2]!.op === true && flat[3]!.speaker === 'seed1',
    'E1 打包树拍平：父楼索引恒小于子楼、说话人随节点带走');

  // E2–E5：绑定执行——各楼按角色表发出、op=楼主、同人多楼合法。
  let sim = NOW + 60 * MIN;
  const r1 = await runPackage(pkg1, '出cos日常', new Map(), sim);
  const a1 = r1.api;
  ok(a1.posts.length === 4, `E2 整串按角色表发满（${a1.posts.length}/4 楼）`);
  ok(a1.posts[0]!.token === 'amb:700' && a1.posts[1]!.token === 'amb:701', 'E3 各楼由绑定的主人发出（不挑人不换嘴）');
  ok(a1.posts[2]!.token === a1.posts[0]!.token, 'E4 op=楼主再发言（第 3 楼与根帖同账号）');
  ok(a1.posts[3]!.token === a1.posts[1]!.token, 'E5 同人多楼合法（seed1 两楼，戏把他拉回来）');
  ok(a1.posts[1]!.replyToId === 'p1' && a1.posts[2]!.replyToId === 'p2' && a1.posts[3]!.replyToId === 'p1', 'E6 楼层挂接正确');
  ok(a1.minted.length === 0, 'E7 角色表齐备时零现造');

  // E8：当事人现造（根 newPersona 发布时实体化专属号）+ 主人失踪现造顶上（素描跟楼走）。
  const pkg2: InventoryPackageNode = {
    text: '接单十年第一次公开挂人', stance: 'attack', newPersona: { sketch: '被欠尾款的约拍摄影师' },
    replies: [
      { text: '支持维权', stance: 'support', speaker: 'ghost_gone' }, // 册上没有这个号 → 现造顶上
      { text: '补个时间线', stance: 'earnest', op: true },
    ],
  };
  sim = r1.endSim + 10 * MIN;
  const r2 = await runPackage(pkg2, '出cos日常', new Map(), sim);
  ok(r2.api.posts.length === 3 && r2.api.minted.length === 2, `E8 当事人专属号 + 失踪主人替身各现造一个（minted=${r2.api.minted.length}）`);
  ok(r2.api.posts[2]!.token === r2.api.posts[0]!.token, 'E8b 当事人 op 回自己帖（专属号贯穿整场戏）');
  const rosterAfter = JSON.parse(fs.readFileSync(rosterFile, 'utf-8')) as { entries: Array<{ sketch?: string }> };
  ok(rosterAfter.entries.some((e) => e.sketch === '被欠尾款的约拍摄影师'), 'E8c 当事人素描随实体化入册（后续内容都归它）');

  // E9：sim 实体也能按角色表出场。
  const pkg3: InventoryPackageNode = {
    text: '圈内人说两句', stance: 'earnest', speaker: 'fan_s',
    replies: [{ text: '同意楼主', stance: 'support', speaker: 'seed2' }],
  };
  const r3 = await runPackage(pkg3, '出cos日常', new Map([[fan.id, fan]]), r2.endSim + 10 * MIN);
  ok(r3.api.posts[0]!.token === `tok:${fan.profile.userId}` && r3.api.posts[1]!.token === 'amb:702', 'E9 sim 实体按角色表发根帖、册内号发回复楼');

  // E10：v2 前的无主旧打包（根无 speaker/newPersona）就地作废，不发布不堵队列。
  store.insertInventoryItems([{ kind: 'package', lifespan: 'evergreen', topic: '出cos日常', shape: 'standalone', stance: 'earnest', text: '旧无主打包', pkg: { text: '旧无主打包', stance: 'earnest', replies: [{ text: 'x', stance: 'support' }] } }], r3.endSim);
  const r4 = await runPackage(pkg1, '出cos日常', new Map(), r3.endSim + 10 * MIN);
  ok(store.listInventory({ topic: '出cos日常', kind: 'package' }).items.length === 0, 'E10 无主旧打包被作废（不回落无主发布）');
  ok(r4.api.posts.length === 4, 'E10b 作废后队列不堵、有效打包照常发满');

  // E11：僵尸打包（话题已退潮/不在注册表）退役清队列。
  store.insertInventoryItems([{ kind: 'package', lifespan: 'topical', topic: '已删话题', shape: 'standalone', stance: 'earnest', text: '没人认得的话题', pkg: { text: 'x', stance: 'earnest', speaker: 'seed0', replies: [] }, sourceTopicId: 555 }], r4.endSim);
  const r5 = await runPackage(pkg1, '出cos日常', new Map(), r4.endSim + 10 * MIN);
  ok(store.listInventory({ topic: '已删话题', kind: 'package' }).items.length === 0, 'E11 僵尸打包（话题不在注册表）被退役、不堵队列');
  ok(r5.api.posts.length === 4, 'E11b 僵尸清理后有效打包照常发满');

  // E12：发布计划审计（kind='publish'）带各楼正文与说话人。
  trace.close();
  const tdb = new Database(path.join(worldDir, 'sim-trace.db'), { readonly: true });
  const prows = tdb.prepare("SELECT detail FROM gm_agent_log WHERE kind = 'publish'").all() as { detail: string }[];
  tdb.close();
  const pdetails = prows.map((r) => JSON.parse(r.detail) as { items?: { text?: string; shape?: string; owner?: string }[] });
  ok(
    pdetails.length > 0 &&
      pdetails.every((d) => (d.items?.length ?? 0) > 0 && d.items!.every((i) => typeof i.text === 'string' && i.text.length > 0 && typeof i.owner === 'string')) &&
      pdetails.some((d) => d.items![0]!.shape === 'standalone' && d.items!.some((i) => i.shape?.startsWith('reply'))),
    'E12 发布计划审计带各楼正文与说话人（根帖 standalone + 回复楼标挂靠）',
  );
  ok(pdetails.some((d) => d.items!.some((i) => i.owner === '楼主')) && pdetails.some((d) => d.items!.some((i) => i.owner?.startsWith('现造：'))), 'E13 审计里 op/现造标注可辨');

  console.log(`\n${passed} passed, ${failed} failed`);
  store.close();
  rmSync(worldDir, { recursive: true, force: true });
  if (failed > 0) process.exit(1);
}

void run();
