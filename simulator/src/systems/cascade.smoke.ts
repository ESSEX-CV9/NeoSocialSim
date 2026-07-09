import path from 'node:path';
import { rmSync, mkdirSync, writeFileSync } from 'node:fs';
import type { NpcProfile } from '@socialsim/shared';
import { loadConfig } from '../config.js';
import { TuningService } from '../tuning/tuning-service.js';
import { EntityRegistry } from '../ecs/entity-registry.js';
import type { Entity, TickContext } from '../ecs/types.js';
import type { ApiClient } from '../api-client.js';
import { NpcStateStore } from '../state/npc-state-store.js';
import { TraceSink } from '../trace/trace-sink.js';
import { WorldRuntime } from './sm/world-runtime.js';
import { DEFAULT_FACTION_RIVALS } from './sm/faction-rivals.js';
import { TopicRegistry } from './sm/topic-registry.js';
import { classifyTier, tierRank } from './sm/attention.js';
import { resolveTopPostTier, scheduleCascadeForPost } from './sm/cascade.js';
import { CascadeScheduler } from './cascade-scheduler.js';
import { CountsWriteback } from './counts-writeback.js';
import { ReplyBatchRunner } from './reply-batch-runner.js';
import { LLMScheduler } from '../llm/scheduler.js';
import type { LlmResolver } from '../llm/registry.js';
import type { ContentBlock, LLMProvider, LLMResponse } from '../llm/types.js';
import { scanInboundMail } from './inbound-mail.js';
import type { EngineCtx } from './sm/engine-ctx.js';
import type { ContentSource, RenderedContent } from '../content-source/types.js';
import { ContentRouter } from '../content-source/router.js';
import { InventoryContentSource } from '../content-source/inventory-content-source.js';
import { AmbientRoster } from '../ambient/ambient-roster.js';

/**
 * L5-4 注意力配给冒烟（纯本地，自带 fixture 现写现清）：
 *  A 判档——各 drivingMode×热度：核心号 high、氛围/纯模拟+冷 low、纯模拟+长青(暖) mid（§5.4 锚点）、
 *    packaged/humanUpTiered→high；resolveTopPostTier 经话题注册表/场景热度定档；
 *  B 入队——按档采样条数（高多/中少/低≤1）、next_at_sim 严格递增、低档 pool_only=1；
 *  C 点火——只发到期条、未来条留 pending、发过标 done、重开 store 续跑剩余（重启安全）；
 *  D 配给——poolOnly（低档）只用模板不动库存；非 poolOnly 领得到库存；无驱动号+非 poolOnly 用氛围号补位；
 *  E 深度——发出后追一条 depth+1 楼中楼（parent=新回复），不超 maxDepth，够深起 pool_only；
 *  F 真人升档——外部真人 reply 我的低档帖→升 high+排高优先级联；引擎内 actor 不升；点赞不升；
 *  G 回复数注水——高档串真实回复够垫底→有界 replyCount 增量（≤maxSlice）；不足垫底不注；中/低档永不注。
 * 跑：npm run smoke:cascade -w @socialsim/simulator
 */

let passed = 0, failed = 0;
function ok(cond: boolean, msg: string): void {
  if (cond) { passed++; console.log(`  PASS ${msg}`); }
  else { failed++; console.error(`  FAIL ${msg}`); }
}

interface PostRow { id: string; authorId: string; content: string; replyToId?: string; createdAt: number; likeCount?: number; replyCount?: number; viewCount?: number }

class FakeApi {
  posts: Array<{ id: string; token: string; text: string; replyToId?: string }> = [];
  minted: Array<{ id: number }> = [];
  updateCalls: Array<{ postId: string; deltas: Record<string, number> }> = [];
  followerPush: Array<{ userId: string; n: number }> = [];
  private registered = new Map<string, PostRow>();
  private replies = new Map<string, PostRow[]>();
  private notifs: unknown[] = [];
  private userPosts = new Map<string, unknown[]>();
  private nextId = 5000;

  reg(p: PostRow): void { this.registered.set(p.id, p); }
  setReplies(rootId: string, rs: PostRow[]): void { this.replies.set(rootId, rs); }
  setNotifs(items: unknown[]): void { this.notifs = items; }
  setUserPosts(handle: string, items: unknown[]): void { this.userPosts.set(handle, items); }

  createPost(token: string, text: string, replyToId?: string): Promise<{ id: string }> {
    const id = `n${this.posts.length + 1}`;
    this.posts.push({ id, token, text, ...(replyToId !== undefined ? { replyToId } : {}) });
    // 新回复也登记，供后续 postById（追串/深度）读取到。
    this.reg({ id, authorId: token.replace(/^tok:|^amb:/, ''), content: text, ...(replyToId !== undefined ? { replyToId } : {}), createdAt: 0 });
    return Promise.resolve({ id });
  }
  getPost(id: string): Promise<{ post: PostRow } | null> {
    const p = this.registered.get(id);
    return Promise.resolve(p ? { post: p } : null);
  }
  getPostReplies(rootId: string): Promise<{ items: PostRow[]; nextCursor: null }> {
    return Promise.resolve({ items: this.replies.get(rootId) ?? [], nextCursor: null });
  }
  getNotifications(): Promise<{ items: unknown[]; nextCursor: null }> {
    return Promise.resolve({ items: this.notifs, nextCursor: null });
  }
  getUserPosts(handle: string): Promise<{ items: unknown[] }> {
    return Promise.resolve({ items: this.userPosts.get(handle) ?? [] });
  }
  adminUpdateCounts(_ak: string, postId: string, deltas: Record<string, number>): Promise<void> {
    this.updateCalls.push({ postId, deltas });
    return Promise.resolve();
  }
  adminSetFollowerCount(_ak: string, userId: string, n: number): Promise<void> {
    this.followerPush.push({ userId, n });
    return Promise.resolve();
  }
  adminLoginAs(_ak: string, userId: number): Promise<{ token: string; userId: number; handle: string; displayName: string }> {
    return Promise.resolve({ token: `amb:${userId}`, userId, handle: `h${userId}`, displayName: `d${userId}` });
  }
  adminCreateUser(_ak: string, body: { handle: string; displayName: string }): Promise<{ id: number; handle: string; displayName: string; password: string }> {
    const id = this.nextId++;
    this.minted.push({ id });
    return Promise.resolve({ id, handle: body.handle, displayName: body.displayName, password: 'x' });
  }
  searchMedia(): Promise<{ results: unknown[] }> { return Promise.resolve({ results: [] }); }
  getActiveTopics(): Promise<{ topics: unknown[] }> { return Promise.resolve({ topics: [] }); }
}

const cfg = loadConfig();
const dataDir = cfg.dataDir;
const WORLD = 'cascade-smoke';
const worldDir = path.join(dataDir, 'worlds', WORLD);
rmSync(worldDir, { recursive: true, force: true });
mkdirSync(worldDir, { recursive: true });
mkdirSync(path.join(worldDir, 'topics', '出cos日常'), { recursive: true });
writeFileSync(
  path.join(worldDir, 'topics', '出cos日常', 'dossier.json'),
  JSON.stringify({ lifespan: 'evergreen', background: 'coser 圈日常', audience: ['coser', '漫展'], keywords: ['cos', '漫展'] }),
  'utf-8',
);
// 确定性 tuning：固定条数/延迟，便于断言。branchProb 默认 0（C/D/F/G 不受追串干扰）；E 组临时改 1。
function baseTuning(branchProb: number): unknown {
  return {
    inventory: { checkIntervalRealMs: 0 },
    cascade: {
      reactionsByTier: { high: [3, 3], mid: [1, 1], low: [1, 1] },
      firstDelaySimMin: { min: 0, max: 0 },
      delaySimMin: { min: 1, max: 1 },
      maxDepth: 2, branchProb, branchDecay: 1.0, deepPoolOnlyDepth: 1,
      lowTierPoolOnly: true, maxDrainPerTick: 100,
    },
    attention: { upTier: { onReply: true, onLike: false, toTier: 'high', reactionCount: [2, 2], delaySimMin: { min: 0, max: 0 } } },
    counts: { writebackIntervalRealMs: 0, replyInject: { enabled: true, minRealFloor: 5, sliceFrac: 0.4, maxSlice: 30 } },
  };
}
const tuningPath = path.join(worldDir, 'tuning.json');
writeFileSync(tuningPath, JSON.stringify(baseTuning(0)), 'utf-8');

const tuning = new TuningService(dataDir);
tuning.load(WORLD);
let store = new NpcStateStore(dataDir, tuning);
store.setWorld(WORLD);
const trace = new TraceSink(dataDir);
trace.setWorld(WORLD);
const rivals = DEFAULT_FACTION_RIVALS;
const runtime = new WorldRuntime();

const registry = new EntityRegistry();
function mk(userId: number, handle: string, drivingMode: NpcProfile['drivingMode'], factions: string[] = ['coser'], interests: string[] = ['coser']): Entity {
  const profile: NpcProfile = {
    userId, handle, drivingMode, degradePolicy: 'degrade',
    alignment: { lawfulness: 0, morality: 0 },
    interests, factions, chronotype: 'balanced',
  };
  const e = registry.register({ userId: String(userId), displayName: handle, profile }, tuning);
  e.auth = { token: `tok:${userId}`, expiresAt: Date.now() + 3600_000 };
  return e;
}

const NOW = Date.parse('2026-07-06T12:00:00');
const MIN = 60_000;
const tick = (t: number, n: number): TickContext => ({ simTime: t, tickNumber: n, deltaMs: 1000 });

function poolStub(): ContentSource {
  return { render: (): Promise<RenderedContent> => Promise.resolve({ text: '模板回复', source: 'pool', scene: '出cos日常', topic: { scene: '出cos日常', bindings: {} } }) };
}

async function run(): Promise<void> {
  const topics = new TopicRegistry(dataDir, new FakeApi() as unknown as ApiClient, 'tok', tuning);
  await topics.refresh();

  console.log('A. 判档');
  ok(classifyTier({ drivingMode: 'pure_llm', topicHeat: 0 }, tuning) === 'high', 'A1 纯 LLM 核心号 → high');
  ok(classifyTier({ drivingMode: 'half_llm', topicHeat: 0 }, tuning) === 'high', 'A2 半 LLM 核心号 → high');
  ok(classifyTier({ drivingMode: 'pure_sim', topicHeat: 0.1 }, tuning) === 'low', 'A3 纯模拟号 + 冷话题 → low');
  ok(classifyTier({ drivingMode: 'ambient', topicHeat: 0.1 }, tuning) === 'low', 'A4 氛围号 + 冷话题 → low');
  ok(classifyTier({ drivingMode: 'pure_sim', topicHeat: 0.5 }, tuning) === 'mid', 'A5 纯模拟号 + 暖话题(长青) → mid（§5.4 锚点）');
  ok(classifyTier({ drivingMode: 'pure_sim', topicHeat: 0.99 }, tuning) === 'mid', 'A6 热度封顶不达 high（cap=mid）');
  ok(classifyTier({ drivingMode: 'pure_sim', topicHeat: 0.1, packaged: true }, tuning) === 'high', 'A7 打包串根 → high');
  ok(classifyTier({ drivingMode: 'pure_sim', topicHeat: 0.1, humanUpTiered: true }, tuning) === 'high', 'A8 真人升过档 → high');
  ok(resolveTopPostTier({ drivingMode: 'pure_sim', topicName: '出cos日常', topics, runtime, tuning }) === 'mid', 'A9 resolveTopPostTier 经注册表热度(长青=暖)定 mid');
  runtime.bumpSceneHeat('hot-scene', 2);
  ok(resolveTopPostTier({ drivingMode: 'pure_sim', scene: 'hot-scene', runtime, tuning }) === 'mid', 'A10 无注册话题时用场景热度定档（热→cap mid）');

  console.log('B. 入队');
  scheduleCascadeForPost({ store, tuning, rng: () => 0.5, simNow: NOW, tier: 'high', rootPostId: 'H', topic: '出cos日常' });
  scheduleCascadeForPost({ store, tuning, rng: () => 0.5, simNow: NOW, tier: 'mid', rootPostId: 'M', topic: '出cos日常' });
  scheduleCascadeForPost({ store, tuning, rng: () => 0.5, simNow: NOW, tier: 'low', rootPostId: 'L', topic: '出cos日常' });
  const all = store.listDueCascadeReactions(NOW + 999 * MIN, 500);
  const hRows = all.filter((r) => r.rootPostId === 'H');
  const mRows = all.filter((r) => r.rootPostId === 'M');
  const lRows = all.filter((r) => r.rootPostId === 'L');
  ok(hRows.length === 3, `B1 高档排 3 条（${hRows.length}）`);
  ok(mRows.length === 1, `B2 中档排 1 条（${mRows.length}）`);
  ok(lRows.length === 1 && lRows[0]!.poolOnly, 'B3 低档 ≤1 条且 pool_only');
  const times = hRows.map((r) => r.nextAtSim);
  ok(times[0]! < times[1]! && times[1]! < times[2]!, 'B4 高档各反应 next_at_sim 严格递增（错峰）');
  ok(!hRows[0]!.poolOnly, 'B5 高档不强制模板（可领 LLM/库存）');

  console.log('C. 点火 + 重启安全');
  const api = new FakeApi();
  api.reg({ id: 'root1', authorId: '9701', content: '主角发帖', createdAt: NOW });
  store.putPostMeta({ postId: 'root1', authorId: '9701', rootId: 'root1', topic: { scene: '出cos日常', bindings: {} }, attentionTier: 'high', createdAtSim: NOW });
  const author = mk(9701, 'aeri', 'pure_llm');
  const fans = [mk(9711, 'fanA', 'pure_sim'), mk(9712, 'fanB', 'pure_sim'), mk(9713, 'fanC', 'pure_sim')];
  const emap = new Map<string, Entity>([[author.id, author], ...fans.map((f) => [f.id, f] as [string, Entity])]);
  const roster = new AmbientRoster(dataDir, WORLD, api as unknown as ApiClient, 'ak', tuning, rivals);
  await roster.loadAndLogin();
  const router = new ContentRouter({ pool: poolStub(), inventory: new InventoryContentSource(store) });
  const sched = new CascadeScheduler(api as unknown as ApiClient, tuning, trace, store, () => ({}) as never, router, runtime, emap, rivals, topics, roster, 'zh', null, null, '');
  // 排 2 条：一条现在到期、一条 5 分钟后。
  scheduleCascadeForPost({ store, tuning, rng: () => 0, simNow: NOW, tier: 'mid', rootPostId: 'root1', topic: '出cos日常' }); // firstDelay 0 → 立即到期
  store.enqueueCascadeReactions([{ rootPostId: 'root1', parentPostId: 'root1', topic: '出cos日常', tier: 'mid', depth: 0, poolOnly: false, nextAtSim: NOW + 5 * MIN }]);
  await sched.update([], tick(NOW, 1));
  const repliesAfter1 = api.posts.filter((p) => p.replyToId === 'root1');
  ok(repliesAfter1.length === 1, `C1 只点火到期的 1 条（发出 ${repliesAfter1.length} 条回复挂到 root1）`);
  const pendingAfter1 = store.listDueCascadeReactions(NOW + 999 * MIN, 500).filter((r) => r.rootPostId === 'root1');
  ok(pendingAfter1.length === 1 && pendingAfter1[0]!.nextAtSim === NOW + 5 * MIN, 'C2 未到期的 1 条仍 pending');
  // 重开 store：pending 行留在库，新调度器续跑剩余。
  store.close();
  store = new NpcStateStore(dataDir, tuning);
  store.setWorld(WORLD);
  const router2 = new ContentRouter({ pool: poolStub(), inventory: new InventoryContentSource(store) });
  const sched2 = new CascadeScheduler(api as unknown as ApiClient, tuning, trace, store, () => ({}) as never, router2, runtime, emap, rivals, topics, roster, 'zh', null, null, '');
  await sched2.update([], tick(NOW + 6 * MIN, 2));
  ok(api.posts.filter((p) => p.replyToId === 'root1').length === 2, 'C3 重启后续跑剩余 1 条（重启安全）');
  ok(store.listDueCascadeReactions(NOW + 999 * MIN, 500).filter((r) => r.rootPostId === 'root1').length === 0, 'C4 全部点火后无 pending 残留');

  console.log('D. 配给：低档只模板、库存不动；非低档领库存；氛围补位');
  store.insertInventoryItems([
    { kind: 'loose', lifespan: 'evergreen', topic: '出cos日常', shape: 'reply', stance: 'support', text: '太强了' },
    { kind: 'loose', lifespan: 'evergreen', topic: '出cos日常', shape: 'reply', stance: 'earnest', text: '认真蹲' },
    { kind: 'loose', lifespan: 'evergreen', topic: '出cos日常', shape: 'reply', stance: 'neutral', text: '路过' },
    { kind: 'loose', lifespan: 'evergreen', topic: '出cos日常', shape: 'reply', stance: 'attack', text: '这也配' },
    { kind: 'loose', lifespan: 'evergreen', topic: '出cos日常', shape: 'reply', stance: 'mock', text: '典中典' },
  ], NOW);
  const invUsed = (): number => store.listInventory({ topic: '出cos日常', shape: 'reply' }).items.reduce((s, i) => s + i.usedCount, 0);
  api.reg({ id: 'rootLow', authorId: '9701', content: '冷帖', createdAt: NOW });
  store.putPostMeta({ postId: 'rootLow', authorId: '9701', rootId: 'rootLow', topic: { scene: '出cos日常', bindings: {} }, attentionTier: 'low', createdAtSim: NOW });
  const before = invUsed();
  store.enqueueCascadeReactions([{ rootPostId: 'rootLow', parentPostId: 'rootLow', topic: '出cos日常', tier: 'low', depth: 0, poolOnly: true, nextAtSim: NOW }]);
  await sched2.update([], tick(NOW, 3));
  ok(api.posts.some((p) => p.replyToId === 'rootLow') && invUsed() === before, 'D1 低档 poolOnly：发出回复但库存 used_count 未动（只用模板）');
  api.reg({ id: 'rootHi', authorId: '9701', content: '热帖', createdAt: NOW });
  store.putPostMeta({ postId: 'rootHi', authorId: '9701', rootId: 'rootHi', topic: { scene: '出cos日常', bindings: {} }, attentionTier: 'high', createdAtSim: NOW });
  store.enqueueCascadeReactions([{ rootPostId: 'rootHi', parentPostId: 'rootHi', topic: '出cos日常', tier: 'high', depth: 0, poolOnly: false, nextAtSim: NOW }]);
  const postsBeforeHi = api.posts.length;
  await sched2.update([], tick(NOW, 4));
  // v2 回复退出预生成（§5.4）：驱动号的级联回复不再领库存——过渡期落模板，现写批见切片 D。
  ok(api.posts.length > postsBeforeHi && invUsed() === before, 'D2 非 poolOnly：驱动号回复不领库存（回复退出预生成，过渡落模板）');
  // v2：无 batch 模型时氛围位冷着（不领罐头不硬凑）——现写批路径见 H 组。
  api.reg({ id: 'rootAmb', authorId: '9701', content: '需补位', createdAt: NOW });
  store.putPostMeta({ postId: 'rootAmb', authorId: '9701', rootId: 'rootAmb', topic: { scene: '出cos日常', bindings: {} }, attentionTier: 'mid', createdAtSim: NOW });
  const emptyEmap = new Map<string, Entity>(); // 无任何驱动号
  const schedNoDriven = new CascadeScheduler(api as unknown as ApiClient, tuning, trace, store, () => ({}) as never, router2, runtime, emptyEmap, rivals, topics, roster, 'zh', null, null, '');
  store.enqueueCascadeReactions([{ rootPostId: 'rootAmb', parentPostId: 'rootAmb', topic: '出cos日常', tier: 'mid', depth: 0, poolOnly: false, nextAtSim: NOW }]);
  const mintedBefore = api.minted.length;
  await schedNoDriven.update([], tick(NOW, 5));
  ok(api.minted.length === mintedBefore && !api.posts.some((p) => p.replyToId === 'rootAmb'), 'D3 无 batch 模型时氛围位冷着（回复退出预生成，不领罐头）');
  ok(store.listDueCascadeReactions(NOW + 999 * MIN, 500).every((r) => r.rootPostId !== 'rootAmb'), 'D3b 冷着的反应作废不重排');

  console.log('E. 深度追串');
  // 临时把 branchProb 改 1（必追串），reload tuning；maxDepth=2、deepPoolOnlyDepth=1。
  writeFileSync(tuningPath, JSON.stringify(baseTuning(1)), 'utf-8');
  tuning.load(WORLD);
  api.reg({ id: 'rootE', authorId: '9701', content: 'E 根', createdAt: NOW });
  store.putPostMeta({ postId: 'rootE', authorId: '9701', rootId: 'rootE', topic: { scene: '出cos日常', bindings: {} }, attentionTier: 'high', createdAtSim: NOW });
  const postsBeforeE = api.posts.length;
  store.enqueueCascadeReactions([{ rootPostId: 'rootE', parentPostId: 'rootE', topic: '出cos日常', tier: 'high', depth: 0, poolOnly: false, nextAtSim: NOW }]);
  await sched2.update([], tick(NOW, 6)); // depth0 发出 + branchProb=1 → 排 depth1
  const firstReply = api.posts[postsBeforeE]!;
  const depth1 = store.listDueCascadeReactions(NOW + 999 * MIN, 500).filter((r) => r.rootPostId === 'rootE' && r.depth === 1);
  ok(depth1.length === 1 && depth1[0]!.parentPostId === firstReply.id, 'E1 发出后追一条 depth1 楼中楼（parent=新回复）');
  ok(depth1[0]!.poolOnly === true, 'E2 depth ≥ deepPoolOnlyDepth(1) 起只用模板');
  // 继续排空：depth1→depth2，depth2 到 maxDepth 不再追；最终无 pending（追串会终止、不无限）。
  await sched2.update([], tick(NOW + 2 * MIN, 7));
  await sched2.update([], tick(NOW + 4 * MIN, 8));
  await sched2.update([], tick(NOW + 6 * MIN, 9));
  const leftE = store.listDueCascadeReactions(NOW + 999 * MIN, 500).filter((r) => r.rootPostId === 'rootE');
  ok(leftE.length === 0, 'E3 追串在 maxDepth 处终止（排空、无残留、不无限）');
  // 复位 branchProb=0，后续 F/G 不受追串影响（虽不排空 cascade，稳妥起见）。
  writeFileSync(tuningPath, JSON.stringify(baseTuning(0)), 'utf-8');
  tuning.load(WORLD);

  console.log('F. 真人升档');
  api.reg({ id: 'coldRoot', authorId: '9711', content: 'fanA 的冷帖', createdAt: NOW });
  store.putPostMeta({ postId: 'coldRoot', authorId: '9711', rootId: 'coldRoot', topic: { scene: '出cos日常', bindings: {} }, attentionTier: 'low', createdAtSim: NOW });
  api.reg({ id: 'humanReply', authorId: '80001', content: '真人来了', replyToId: 'coldRoot', createdAt: NOW }); // 80001 不在 entityMap = 真人
  const fanA = fans[0]!; // userId 9711 = coldRoot 作者
  fanA.flags.lastSeenNotificationId = 0; // 越过首扫只立水位
  const upCtx = { api, tuning, store, runtime, entityMap: emap, topics, worldLanguage: 'zh', statusQueue: null, rpRounds: null, simNow: NOW, tickNumber: 8, log: () => {}, view: undefined } as unknown as EngineCtx;
  // 需要 view 供 postById：给 upCtx 造一个真 WorldView。
  const { WorldView } = await import('./sm/world-view.js');
  (upCtx as unknown as { view: unknown }).view = new WorldView(api as unknown as ApiClient, store);
  const casBeforeUp = store.countCascadeReactions('coldRoot');
  api.setNotifs([{ id: 1, type: 'reply', actor: { id: 80001, handle: 'human' }, postId: 'humanReply', postExcerpt: '真人来了' }]);
  await scanInboundMail(fanA, upCtx);
  ok(store.getPostMeta('coldRoot')?.attentionTier === 'high', 'F1 真人 reply → 串根升到 high');
  ok(store.countCascadeReactions('coldRoot') === casBeforeUp + 2, 'F2 升档后排 2 条高优先级联（attention.upTier.reactionCount）');
  // 引擎内 actor 不升：换一条低档帖，通知发起者是被驱动号。
  api.reg({ id: 'coldRoot2', authorId: '9711', content: 'fanA 冷帖2', createdAt: NOW });
  store.putPostMeta({ postId: 'coldRoot2', authorId: '9711', rootId: 'coldRoot2', topic: { scene: '出cos日常', bindings: {} }, attentionTier: 'low', createdAtSim: NOW });
  fanA.flags.lastSeenNotificationId = 1;
  api.reg({ id: 'engineReply', authorId: '9712', content: '引擎回复', replyToId: 'coldRoot2', createdAt: NOW });
  api.setNotifs([{ id: 2, type: 'reply', actor: { id: 9712, handle: 'fanB' }, postId: 'engineReply', postExcerpt: '引擎回复' }]); // 9712 在 entityMap
  await scanInboundMail(fanA, { ...upCtx, simNow: NOW, tickNumber: 9 } as EngineCtx);
  ok(store.getPostMeta('coldRoot2')?.attentionTier === 'low', 'F3 引擎内 actor 的回复不触发升档（分流去重）');
  // 点赞不升：换低档帖 + like 通知。
  api.reg({ id: 'coldRoot3', authorId: '9711', content: 'fanA 冷帖3', createdAt: NOW });
  store.putPostMeta({ postId: 'coldRoot3', authorId: '9711', rootId: 'coldRoot3', topic: { scene: '出cos日常', bindings: {} }, attentionTier: 'low', createdAtSim: NOW });
  fanA.flags.lastSeenNotificationId = 2;
  api.setNotifs([{ id: 3, type: 'like', actor: { id: 80002, handle: 'human2' }, postId: 'coldRoot3', postExcerpt: '' }]);
  await scanInboundMail(fanA, { ...upCtx, simNow: NOW, tickNumber: 10 } as EngineCtx);
  ok(store.getPostMeta('coldRoot3')?.attentionTier === 'low', 'F4 单纯点赞不触发升档（用户定）');

  console.log('G. 回复数注水边界');
  const wb = new CountsWriteback(tuning, store, api as unknown as ApiClient, 'ak');
  const kol = mk(9721, 'kol', 'pure_llm');
  kol.flags.syntheticFollowers = 50000;
  // 高档 + 真实回复够垫底（8 ≥ 5）→ 注 slice=round(8*0.4)=3。
  api.reg({ id: 'hiThread', authorId: '9721', content: 'KOL 高档串', createdAt: NOW });
  store.putPostMeta({ postId: 'hiThread', authorId: '9721', rootId: 'hiThread', topic: { scene: '出cos日常', bindings: {} }, attentionTier: 'high', birthSceneHeat: 0.5, createdAtSim: NOW });
  api.setUserPosts('kol', [{ id: 'hiThread', likeCount: 20, replyCount: 8 }]);
  await wb.update([kol], tick(NOW + MIN, 20));
  const hiCall = api.updateCalls.filter((c) => c.postId === 'hiThread').pop();
  ok(hiCall?.deltas.replyCount === 3, `G1 高档串真实回复够垫底 → 注一小截折叠（replyCount Δ=${hiCall?.deltas.replyCount}，=round(8×0.4)）`);
  ok((hiCall?.deltas.replyCount ?? 0) <= 30, 'G2 注水量受 maxSlice 上限约束');
  const hiMeta = store.listInflatablePosts(NOW - 1000 * MIN, 500).find((p) => p.postId === 'hiThread');
  ok(hiMeta?.injectedReplies === 3, 'G3 injected_replies 记账（只增收敛）');
  // 高档但真实回复不足垫底（3 < 5）→ 不注回复数。
  api.reg({ id: 'hiThin', authorId: '9721', content: '高档冷清', createdAt: NOW });
  store.putPostMeta({ postId: 'hiThin', authorId: '9721', rootId: 'hiThin', topic: { scene: '出cos日常', bindings: {} }, attentionTier: 'high', birthSceneHeat: 0.5, createdAtSim: NOW });
  api.setUserPosts('kol', [{ id: 'hiThread', likeCount: 20, replyCount: 8 }, { id: 'hiThin', likeCount: 5, replyCount: 3 }]);
  api.updateCalls.length = 0;
  await wb.update([kol], tick(NOW + 2 * MIN, 21));
  const thinCall = api.updateCalls.filter((c) => c.postId === 'hiThin').pop();
  ok(thinCall !== undefined && thinCall.deltas.replyCount === undefined, 'G4 真实回复不足垫底 → 不注回复数（回复数全真实）');
  // 中档帖真实回复很多也不注。
  api.reg({ id: 'midThread', authorId: '9721', content: '中档串', createdAt: NOW });
  store.putPostMeta({ postId: 'midThread', authorId: '9721', rootId: 'midThread', topic: { scene: '出cos日常', bindings: {} }, attentionTier: 'mid', birthSceneHeat: 0.5, createdAtSim: NOW });
  api.setUserPosts('kol', [{ id: 'midThread', likeCount: 20, replyCount: 50 }]);
  api.updateCalls.length = 0;
  await wb.update([kol], tick(NOW + 3 * MIN, 22));
  const midCall = api.updateCalls.filter((c) => c.postId === 'midThread').pop();
  ok(midCall !== undefined && midCall.deltas.replyCount === undefined, 'G5 中档串永不注回复数（即便真实回复很多）');

  console.log('H. 现写批（v2 §5.4 点火现写）');
  // 有 batch 模型：级联点火配好说话人攒批，tick 末一次调用集体写出——写手看得见父帖原文。
  const batchCalls: Array<{ system?: string; user: string }> = [];
  const scriptedBatch: LLMProvider = {
    chat(reqq: { system?: string; messages: Array<{ content: unknown }> }): Promise<LLMResponse> {
      batchCalls.push({ ...(reqq.system !== undefined ? { system: reqq.system } : {}), user: String(reqq.messages[0]?.content ?? '') });
      return Promise.resolve({
        content: [{ type: 'tool_use', id: 'rb1', name: 'submit_replies', input: { replies: [
          { job: 1, text: '看着父帖写的第一条' },
          { job: 2, text: '氛围号的现写回应' },
        ] } } as ContentBlock],
        stopReason: 'tool_use',
        usage: { inputTokens: 1, outputTokens: 1 },
      });
    },
  };
  const batchResolver = { resolve: (role: string) => (role === 'batch' ? { provider: scriptedBatch, model: 'fake' } : null), media: () => ({ captionEnabled: false, directVision: false }) } as unknown as LlmResolver;
  const rbRunner = new ReplyBatchRunner(batchResolver, new LLMScheduler(), roster);
  const schedBatch = new CascadeScheduler(api as unknown as ApiClient, tuning, trace, store, () => ({}) as never, router2, runtime, emap, rivals, topics, roster, 'zh', null, null, '', rbRunner);
  await sched2.update([], tick(NOW + 9 * MIN, 29)); // 排空 F 组残留（无 batch 模型走老路/作废），保 H 组任务序号干净
  // 任务一：有相容驱动号（fan）→ sim 说话人；任务二：串里 fan 们都已发过言 → 氛围号补位。
  api.reg({ id: 'rbRoot1', authorId: '9701', content: '这套约拍尾款到底谁付', createdAt: NOW });
  store.putPostMeta({ postId: 'rbRoot1', authorId: '9701', rootId: 'rbRoot1', topic: { scene: '出cos日常', bindings: {} }, attentionTier: 'high', createdAtSim: NOW });
  api.reg({ id: 'rbRoot2', authorId: '9701', content: '第二串根帖', createdAt: NOW });
  store.putPostMeta({ postId: 'rbRoot2', authorId: '9701', rootId: 'rbRoot2', topic: { scene: '出cos日常', bindings: {} }, attentionTier: 'mid', createdAtSim: NOW });
  api.setReplies('rbRoot2', fans.map((f, i) => ({ id: `pre${i}`, authorId: f.profile.userId, content: '已发过言', createdAt: NOW })));
  store.enqueueCascadeReactions([
    { rootPostId: 'rbRoot1', parentPostId: 'rbRoot1', topic: '出cos日常', tier: 'high', depth: 0, poolOnly: false, nextAtSim: NOW },
    { rootPostId: 'rbRoot2', parentPostId: 'rbRoot2', topic: '出cos日常', tier: 'mid', depth: 0, poolOnly: false, nextAtSim: NOW },
  ]);
  const postsBeforeH = api.posts.length;
  await schedBatch.update([], tick(NOW + 10 * MIN, 30));
  await new Promise((r) => setTimeout(r, 200)); // 冲批脱钩执行，等落地
  ok(batchCalls.length === 1, `H1 每 tick 至多一次批量调用（${batchCalls.length}）`);
  ok(batchCalls[0]!.user.includes('这套约拍尾款到底谁付'), 'H2 写手看得见父帖原文（罐头失配从机制上消失）');
  const newPosts = api.posts.slice(postsBeforeH);
  ok(newPosts.some((p) => p.replyToId === 'rbRoot1' && p.token.startsWith('tok:') && p.text === '看着父帖写的第一条'), 'H3 sim 说话人的现写回复落地（走完整后果段）');
  ok(newPosts.some((p) => p.replyToId === 'rbRoot2' && p.token.startsWith('amb:') && p.text === '氛围号的现写回应'), 'H4 驱动号占满的串由氛围号补位现写');
  // 批失败作废：换一个必炸的 provider，反应标 done（进批即认领）、无帖落地、不重排。
  const failingResolver = { resolve: (role: string) => (role === 'batch' ? { provider: { chat: () => Promise.reject(new Error('boom')) } as LLMProvider, model: 'fake' } : null), media: () => ({ captionEnabled: false, directVision: false }) } as unknown as LlmResolver;
  const rbFail = new ReplyBatchRunner(failingResolver, new LLMScheduler(), roster);
  const schedFail = new CascadeScheduler(api as unknown as ApiClient, tuning, trace, store, () => ({}) as never, router2, runtime, emap, rivals, topics, roster, 'zh', null, null, '', rbFail);
  api.reg({ id: 'rbRoot3', authorId: '9701', content: '第三串', createdAt: NOW });
  store.putPostMeta({ postId: 'rbRoot3', authorId: '9701', rootId: 'rbRoot3', topic: { scene: '出cos日常', bindings: {} }, attentionTier: 'mid', createdAtSim: NOW });
  store.enqueueCascadeReactions([{ rootPostId: 'rbRoot3', parentPostId: 'rbRoot3', topic: '出cos日常', tier: 'mid', depth: 0, poolOnly: false, nextAtSim: NOW }]);
  const postsBeforeFail = api.posts.length;
  await schedFail.update([], tick(NOW + 20 * MIN, 31));
  await new Promise((r) => setTimeout(r, 150));
  ok(api.posts.length === postsBeforeFail && store.listDueCascadeReactions(NOW + 999 * MIN, 500).every((r) => r.rootPostId !== 'rbRoot3'),
    'H5 批调用失败这批反应作废（宁缺毋滥、不重排，下批照常）');

  console.log(`\n${passed} passed, ${failed} failed`);
  store.close();
  trace.close();
  rmSync(worldDir, { recursive: true, force: true });
  if (failed > 0) process.exit(1);
}

void run();
