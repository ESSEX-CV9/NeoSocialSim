import path from 'node:path';
import { rmSync, mkdirSync, writeFileSync } from 'node:fs';
import Database from 'better-sqlite3';
import type { InventoryPackageNode, NpcProfile } from '@socialsim/shared';
import { loadConfig } from '../config.js';
import { TuningService } from '../tuning/tuning-service.js';
import { EntityRegistry } from '../ecs/entity-registry.js';
import type { Entity, TickContext } from '../ecs/types.js';
import type { ApiClient } from '../api-client.js';
import { NpcStateStore } from '../state/npc-state-store.js';
import { TraceSink } from '../trace/trace-sink.js';
import { WorldRuntime } from './sm/world-runtime.js';
import { DEFAULT_FACTION_RIVALS } from './sm/faction-rivals.js';
import { TopicRegistry, allowedStancesFor, pickPostTopic, topicRelationOf } from './sm/topic-registry.js';
import { relevance } from './sm/intent.js';
import type { WorldPost } from './sm/world-view.js';
import type { EngineCtx } from './sm/engine-ctx.js';
import type { ContentRequest, ContentSource, RenderedContent } from '../content-source/types.js';
import { ContentRouter } from '../content-source/router.js';
import { InventoryContentSource } from '../content-source/inventory-content-source.js';
import { PackagePublisher, flattenPackage } from './package-publisher.js';
import { AmbientRoster } from '../ambient/ambient-roster.js';
import fs from 'node:fs';

/**
 * L5-3 库存消费与发布冒烟（纯本地，自带 fixture 现写现清）：
 *  A 话题注册表（词汇桥）——长青 audience / 活跃 tags 两源、fan/rival/passerby/none 关系、立场门、
 *    relevance 经受众词对上兴趣（否则库存帖没人刷得到）；
 *  B 领取与复用闸——立场过滤、最低重复间隔（间隔内不复用、过了可再领）；
 *  C 库存内容来源——顶层帖资格+立场门（自家不骂/对家只踩/无受众没人领）、发出帖带 topic{scene=话题名}、
 *    回复按父帖话题精确匹配 + intent 严格对位（仅 earnest 退 neutral）；
 *  D router——half_llm daily 配比（顶层帖按比例；回复仅父帖为罐头/模板贴）、off 绝不碰库存；
 *  E 打包发布器——楼层拍平、按序发布挂对父楼、相邻楼不同号、无相容账号跳过连带子树、
 *    进度持久化跨 store 重开续发、建计划即退役、并发上限。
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
    return Promise.resolve({ topics: [{ id: 7, title: '新展宣布', description: '官宣阵容', tags: ['漫展'] }] });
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
writeFileSync(path.join(worldDir, 'evergreen-topics.json'), JSON.stringify({
  '出cos日常': { desc: 'coser 圈日常', audience: ['coser', '漫展'] },
  '产品对线': { desc: '鸣潮玩家的阵地', audience: ['鸣潮'] },
  '无主话题': { desc: '作者忘了写受众' },
}), 'utf-8');
writeFileSync(path.join(worldDir, 'tuning.json'), JSON.stringify({
  inventory: {
    checkIntervalRealMs: 0,
    reuseIntervalSimMin: 10, // 复用闸间隔 10 模拟分钟，便于断言两侧
    maxUses: 5,
    halfLlmDailyRatio: 0.5,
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
function mk(userId: number, handle: string, drivingMode: NpcProfile['drivingMode'], opts?: { factions?: string[]; interests?: string[]; inventoryPolicy?: NpcProfile['inventoryPolicy']; degradePolicy?: NpcProfile['degradePolicy'] }): Entity {
  const profile: NpcProfile = {
    userId, handle, drivingMode, degradePolicy: opts?.degradePolicy ?? 'degrade',
    ...(opts?.inventoryPolicy ? { inventoryPolicy: opts.inventoryPolicy } : {}),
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
const halfDaily = mk(9605, 'daily_h', 'half_llm', { factions: ['coser'], interests: ['coser'], inventoryPolicy: 'daily' });
const halfOff = mk(9606, 'off_h', 'half_llm', { factions: ['coser'], interests: ['coser'], inventoryPolicy: 'off' });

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

  // A10-13 LLM 帖打话题标记（遗留②）：pickPostTopic 给 LLM 顶层帖就近判定话题。
  ok(pickPostTopic(topics, fan.profile.factions, fan.profile.interests, rivals, '随手发一条') === '出cos日常', 'A10 无文本信号→落作者主场(fan)话题');
  ok(pickPostTopic(topics, passerby.profile.factions, passerby.profile.interests, rivals, '今天去漫展玩') === '出cos日常', 'A11 文本出现受众词→按信号标');
  ok(pickPostTopic(topics, passerby.profile.factions, passerby.profile.interests, rivals, '随手发一条') === undefined, 'A12 路人无信号无 fan 话题→不硬标');
  ok(pickPostTopic(topics, outsider.profile.factions, outsider.profile.interests, rivals, '钓鱼真好玩') === undefined, 'A13 无资格话题→不标');

  console.log('B. 领取与复用闸');
  store.insertInventoryItems([
    { kind: 'loose', lifespan: 'evergreen', topic: '出cos日常', shape: 'standalone', stance: 'support', text: '今天赶工假发有进展' },
    { kind: 'loose', lifespan: 'evergreen', topic: '出cos日常', shape: 'standalone', stance: 'attack', text: '这圈子全是骗子' },
    { kind: 'loose', lifespan: 'evergreen', topic: '出cos日常', shape: 'reply', stance: 'support', text: '太强了蹲返图' },
    { kind: 'loose', lifespan: 'evergreen', topic: '出cos日常', shape: 'reply', stance: 'neutral', text: '路过看看' },
    { kind: 'loose', lifespan: 'evergreen', topic: '产品对线', shape: 'standalone', stance: 'attack', text: '对面那游戏又炸服了' },
    { kind: 'loose', lifespan: 'evergreen', topic: '无主话题', shape: 'standalone', stance: 'neutral', text: '没人发得出去的话' },
  ], NOW);
  const leasableSupport = store.listLeasableInventory('出cos日常', 'standalone', ['support', 'earnest', 'neutral'], NOW, 10 * MIN);
  ok(leasableSupport.length === 1 && leasableSupport[0]!.stance === 'support', 'B1 立场过滤：只回给定立场集合内的货');
  const itemId = leasableSupport[0]!.id;
  store.markInventoryUse(itemId, NOW, 5);
  ok(store.listLeasableInventory('出cos日常', 'standalone', ['support'], NOW + 5 * MIN, 10 * MIN).length === 0, 'B2 复用闸：间隔内不可再领');
  ok(store.listLeasableInventory('出cos日常', 'standalone', ['support'], NOW + 11 * MIN, 10 * MIN).length === 1, 'B3 复用闸：间隔过了可再领');

  console.log('C. 库存内容来源');
  const inv = new InventoryContentSource(store, topics);
  const ctx = { tuning, store, rivals, topics, simNow: NOW + 11 * MIN, log: () => {} } as unknown as EngineCtx;
  const c1 = await inv.render({ entity: fan, shape: 'standalone' }, ctx, mulberry32(1));
  ok(c1?.source === 'inventory' && c1.topic?.scene === '出cos日常' && c1.scene === '出cos日常', 'C1 fan 领到顶层帖，帖带 topic{scene=话题名}（回复闭环的戳）');
  ok(c1?.text === '今天赶工假发有进展' && c1.mode !== undefined, 'C2 fan 只领得到 support（attack 被立场门挡住）+ 立场翻成模式词');
  const usedAfter = store.listInventory({ topic: '出cos日常', shape: 'standalone' }).items.find((i) => i.id === itemId);
  ok(usedAfter?.usedCount === 2, 'C3 领取即记账（复用闸数据源）');
  const cOutsider = await inv.render({ entity: outsider, shape: 'standalone' }, ctx, mulberry32(2));
  ok(cOutsider === null, 'C4 无关账号领不到任何话题（无主话题也没人领得到）');
  const cRival = await inv.render({ entity: rivalFan, shape: 'standalone' }, ctx, mulberry32(3));
  ok(cRival?.text === '对面那游戏又炸服了', 'C5 对家账号只领得到踩的货（attack/mock）');
  const parentTopic = { scene: '出cos日常', bindings: {} };
  const c6 = await inv.render({ entity: passerby, shape: 'reply', intent: 'support', topic: parentTopic }, ctx, mulberry32(4));
  ok(c6?.text === '太强了蹲返图' && c6.topic?.scene === '出cos日常', 'C6 回复按父帖话题精确匹配 + intent 对位');
  const c7 = await inv.render({ entity: passerby, shape: 'reply', intent: 'earnest', topic: parentTopic }, ctx, mulberry32(5));
  ok(c7?.text === '路过看看', 'C7 earnest 无货退 neutral（中性发言可顶认真聊）');
  const c8 = await inv.render({ entity: passerby, shape: 'reply', intent: 'mock', topic: parentTopic }, ctx, mulberry32(6));
  ok(c8 === null, 'C8 mock 无货不跨立场硬凑');
  const c9 = await inv.render({ entity: passerby, shape: 'reply', intent: 'support', topic: { scene: '原神', bindings: {} } }, ctx, mulberry32(7));
  ok(c9 === null, 'C9 父帖话题不是库存话题（作品维度）→ 没这货架，落模板兜底');

  console.log('D. router：half_llm 库存三选项');
  const calls: string[] = [];
  function stub(name: string, out: RenderedContent | null): ContentSource {
    return { render: () => { calls.push(name); return Promise.resolve(out); } };
  }
  const llmHit = stub('llm', { text: 'LLM 文', source: 'llm' });
  const llmNull = stub('llm', null);
  const poolHit = stub('pool', { text: '模板文', source: 'pool' });
  const invHit = stub('inv', { text: '库存文', source: 'inventory' });
  const dctx = { tuning } as unknown as EngineCtx;
  const lowRng = () => 0; // 恒掷中配比
  const highRng = () => 0.99; // 恒掷不中
  const router = new ContentRouter({ pool: poolHit, llm: llmHit, inventory: invHit });
  calls.length = 0;
  const d1 = await router.render({ entity: halfDaily, shape: 'standalone' }, dctx, lowRng);
  ok(d1?.source === 'inventory' && !calls.includes('llm'), 'D1 daily 顶层帖掷中配比→领库存，不烧 token');
  calls.length = 0;
  const d2 = await router.render({ entity: halfDaily, shape: 'standalone' }, dctx, highRng);
  ok(d2?.source === 'llm' && !calls.includes('inv'), 'D2 daily 掷不中→实时生成');
  calls.length = 0;
  const d3 = await router.render({ entity: halfDaily, shape: 'reply', parentPost: post({ source: 'llm' }) }, dctx, lowRng);
  ok(d3?.source === 'llm' && !calls.includes('inv'), 'D3 daily 回 LLM 帖→绝不拿罐头应具体内容');
  calls.length = 0;
  const d4 = await router.render({ entity: halfDaily, shape: 'reply', parentPost: post({ source: 'inventory' }) }, dctx, lowRng);
  ok(d4?.source === 'inventory', 'D4 daily 回罐头帖→可按配比领库存');
  calls.length = 0;
  const d5 = await router.render({ entity: halfDaily, shape: 'reply', parentPost: post({}) }, dctx, lowRng);
  ok(d5?.source === 'llm' && !calls.includes('inv'), 'D5 daily 回真人帖（无来源注解）→当重要帖处理，实时生成');
  calls.length = 0;
  const d6 = await new ContentRouter({ pool: poolHit, llm: llmNull, inventory: invHit }).render({ entity: halfOff, shape: 'standalone' }, dctx, lowRng);
  ok(d6?.source === 'pool' && !calls.includes('inv'), 'D6 off：降级也绝不碰库存（实时→模板）');

  console.log('E. 打包发布器（挑人：状态机号优先 + 氛围号补位）');
  const runtime = new WorldRuntime();
  const tickAt = (t: number, n: number): TickContext => ({ simTime: t, tickNumber: n, deltaMs: 1000 });
  const rosterFile = path.join(worldDir, 'ambient-roster.json');
  fs.rmSync(rosterFile, { force: true });

  const pkg = {
    text: '爆料：本地展定了', stance: 'earnest' as const,
    replies: [
      { text: '啊啊啊真的假的', stance: 'support' as const, replies: [{ text: '楼上淡定', stance: 'neutral' as const }] },
      { text: '有一说一场地不行', stance: 'earnest' as const },
    ],
  };
  const flat = flattenPackage(pkg);
  ok(flat.length === 4 && flat[0]!.parentIdx === -1 && flat[1]!.parentIdx === 0 && flat[2]!.parentIdx === 1 && flat[3]!.parentIdx === 0,
    'E1 打包树拍平：父楼索引恒小于子楼');

  // 跑一个打包到完成：新建名册（读 roster 文件 + 重登）+ 发布器，逐 tick 推进跨过楼间隔。返回落点。
  async function runPackage(pk: InventoryPackageNode, topicName: string, emap: Map<string, Entity>, startSim: number): Promise<{ api: FakeApi; endSim: number }> {
    const api = new FakeApi();
    const roster = new AmbientRoster(dataDir, WORLD, api as unknown as ApiClient, 'ak', tuning, rivals);
    await roster.loadAndLogin();
    const pub = new PackagePublisher(api as unknown as ApiClient, tuning, store, trace, runtime, emap, rivals, topics, roster);
    store.insertInventoryItems([{ kind: 'package', lifespan: 'evergreen', topic: topicName, shape: 'standalone', stance: pk.stance, text: pk.text, pkg: pk }], startSim);
    let sim = startSim;
    for (let i = 0; i < 40 && (store.pickUnpublishedPackage() || store.listActivePublishPlans().length); i++) {
      await pub.update([], tickAt(sim, i));
      sim += 30 * MIN; // 跨过最大楼间隔，一 tick 推一楼
    }
    return { api, endSim: sim };
  }

  // E2–E6：无状态机号 → 全部氛围号补位（现造），整串发满、各楼不同号、挂接正确。
  let sim = NOW + 60 * MIN;
  const r1 = await runPackage(pkg, '出cos日常', new Map(), sim);
  const a1 = r1.api;
  ok(a1.posts.length === 4, `E2 无状态机号时氛围号补满整串（${a1.posts.length}/4 楼，不再跳过）`);
  ok(new Set(a1.posts.map((p) => p.token)).size === 4, 'E3 四楼四个不同发布者（无自言自语、无一人多楼）');
  ok(a1.posts.every((p) => p.token.startsWith('amb:')), 'E4 全由氛围号发（无状态机号可用）');
  ok(a1.posts[0]!.replyToId === undefined && a1.posts[1]!.replyToId === 'p1' && a1.posts[2]!.replyToId === 'p2' && a1.posts[3]!.replyToId === 'p1',
    'E5 楼层挂接正确（根帖顶层、各楼挂对父楼）');
  ok(a1.minted.length === 4 && fs.existsSync(rosterFile), 'E6 现造 4 个氛围号并落名册');

  // E7：有够条件的状态机号 → 优先用它（fan 是 coser 圈，可发根帖 earnest），其余楼氛围号补位。
  sim = r1.endSim + 10 * MIN;
  const r2 = await runPackage(pkg, '出cos日常', new Map([[fan.id, fan]]), sim);
  const fanPosts = r2.api.posts.filter((p) => p.token === `tok:${fan.profile.userId}`);
  ok(fanPosts.length === 1, `E7 状态机号优先、且本串至多一次（fan 出现 ${fanPosts.length} 次）`);
  ok(r2.api.posts.filter((p) => p.token.startsWith('amb:')).length === 3, 'E7b 其余三楼氛围号补位');

  // E8：冷却——预置 4 个"刚发过"的号（lastUsedAtSim=T0），冷却内另起串不复用、现造新号。
  const T0 = NOW + 10_000 * MIN;
  fs.writeFileSync(rosterFile, JSON.stringify({ entries: [0, 1, 2, 3].map((i) => (
    { userId: String(700 + i), handle: `seed${i}`, displayName: `种子${i}`, style: '中文本名', usedCount: 1, lastUsedAtSim: T0, pro: [], anti: [] }
  )) }), 'utf-8');
  const r3 = await runPackage(pkg, '出cos日常', new Map(), T0 + 10 * MIN); // 距 T0 仅 10min < 冷却(180) → 种子都在冷却
  ok(r3.api.minted.length === 4, `E8 冷却内老号不复用、现造 4 个新号（minted=${r3.api.minted.length}）`);
  ok((JSON.parse(fs.readFileSync(rosterFile, 'utf-8')).entries.length as number) === 8, 'E8b 名册累积到 8（4 种子 + 4 新造）');

  // E9：冷却过后老号复用（不再现造）。
  const r4 = await runPackage(pkg, '出cos日常', new Map(), T0 + 100000 * MIN); // 远超冷却 → 8 个老号全可用
  ok(r4.api.minted.length === 0 && r4.api.posts.length === 4, `E9 冷却过后复用老号、不再现造（minted=${r4.api.minted.length}）`);

  // E10：防翻脸——预置一个"挺过原神"的号，遇到"挺鸣潮"（原神对家）的楼被记账挡掉、改现造。
  fs.writeFileSync(rosterFile, JSON.stringify({ entries: [
    { userId: '800', handle: 'oldfan', displayName: '老原批', style: '中文本名', usedCount: 1, lastUsedAtSim: 0, pro: ['原神'], anti: [] },
  ] }), 'utf-8');
  const proMc = { text: '鸣潮这波真的强', stance: 'support' as const, replies: [{ text: '确实', stance: 'support' as const }] };
  sim = r4.endSim + 100000 * MIN;
  const r5 = await runPackage(proMc, '产品对线', new Map(), sim); // 产品对线 受众=鸣潮
  ok(!r5.api.posts.some((p) => p.token === 'amb:800'), 'E10 挺过原神的号不被派去挺鸣潮（记账防翻脸）');
  ok(r5.api.minted.length >= 1, 'E10b 无相容老号 → 现造新号补位');

  // E11：僵尸打包（话题已退潮/不在注册表）不堵队列——退役清理，后续有效打包照发。
  store.insertInventoryItems([{ kind: 'package', lifespan: 'topical', topic: '已删话题', shape: 'standalone', stance: 'earnest', text: '没人认得的话题', pkg: { text: 'x', stance: 'earnest', replies: [{ text: 'y', stance: 'support' }] }, sourceTopicId: 555 }], NOW);
  const rOrphan = await runPackage(pkg, '出cos日常', new Map(), r5.endSim + 100000 * MIN);
  ok(store.listInventory({ topic: '已删话题', kind: 'package' }).items.length === 0, 'E11 僵尸打包（话题不在注册表）被退役、不堵队列');
  ok(rOrphan.api.posts.length === 4, 'E11b 僵尸清理后有效打包照常发满');

  // E12：发布计划审计（kind='publish'，与补货 'batch' 分开）带各楼正文（观测面板可见这串要发什么，不止 meta）。
  trace.close();
  const tdb = new Database(path.join(worldDir, 'sim-trace.db'), { readonly: true });
  const prows = tdb.prepare("SELECT detail FROM gm_agent_log WHERE kind = 'publish'").all() as { detail: string }[];
  tdb.close();
  const pdetails = prows.map((r) => JSON.parse(r.detail) as { items?: { text?: string; shape?: string }[] });
  ok(
    pdetails.length > 0 &&
      pdetails.every((d) => (d.items?.length ?? 0) > 0 && d.items!.every((i) => typeof i.text === 'string' && i.text.length > 0)) &&
      pdetails.some((d) => d.items![0]!.shape === 'standalone' && d.items!.some((i) => i.shape?.startsWith('reply'))),
    'E12 发布计划审计带各楼正文（根帖 standalone + 回复楼标挂靠）',
  );

  console.log(`\n${passed} passed, ${failed} failed`);
  store.close();
  rmSync(worldDir, { recursive: true, force: true });
  if (failed > 0) process.exit(1);
}

void run();
