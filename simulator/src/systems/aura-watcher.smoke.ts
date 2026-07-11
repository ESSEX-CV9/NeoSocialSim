import path from 'node:path';
import { rmSync, mkdirSync, writeFileSync } from 'node:fs';
import type { StoryRunResponse } from '@socialsim/shared';
import { loadConfig } from '../config.js';
import { TuningService } from '../tuning/tuning-service.js';
import { NpcStateStore } from '../state/npc-state-store.js';
import type { ApiClient } from '../api-client.js';
import type { Entity } from '../ecs/types.js';
import { WorldRuntime } from './sm/world-runtime.js';
import { TopicRegistry, type TopicInfo } from './sm/topic-registry.js';
import { AuraWatcher } from './aura-watcher.js';
import { GmDirector, type StoryRunnerLike } from './gm-director.js';
import { readPromotionQueue } from './aura-promotion.js';
import { KV_LAST_STORY_RUN, type StoryTrigger } from './story-runner.js';

/**
 * 真人帖观察器冒烟（拟真性防护，纯本地 fixture 现写现清，零 LLM）：
 *  A 光环反应（首扫立水位不排 / 话题相关 vs 通用 / 三档配额与档位 / 已见不重排 / 被驱动号跳过）；
 *  B 升格前置闸（互动不够 / 粉丝不够 / 都够入队 / 冷却拦 / 话题容量拦）；
 *  C GM 弹升格队列（humanPost 触发携带候选、消费后清队列、关着不消费）。
 * 跑：npm run smoke:aura -w @socialsim/simulator
 */

let passed = 0, failed = 0;
function ok(cond: boolean, msg: string): void {
  if (cond) { passed++; console.log(`  PASS ${msg}`); }
  else { failed++; console.error(`  FAIL ${msg}`); }
}

const cfg = loadConfig();
const dataDir = cfg.dataDir;
const WORLD = 'aura-smoke';
const worldDir = path.join(dataDir, 'worlds', WORLD);
rmSync(worldDir, { recursive: true, force: true });
mkdirSync(worldDir, { recursive: true });

const SIM0 = Date.parse('2026-07-11T12:00:00');
const H = 3_600_000;
const FAR = Number.MAX_SAFE_INTEGER;

/** 假真站帖库：handle → 顶层帖（新→旧）。 */
const postsByHandle: Record<string, Array<Record<string, any>>> = {};
/** 假粉丝数 / 昵称。 */
const profileByHandle: Record<string, { followerCount: number; displayName?: string }> = {};

const api = {
  getUserPosts: (handle: string) => Promise.resolve({ items: postsByHandle[handle] ?? [], nextCursor: undefined }),
  getUserByHandle: (handle: string) => Promise.resolve({ user: profileByHandle[handle] ?? { followerCount: 0 } }),
} as unknown as ApiClient;

/** 话题注册表桩：mutable 列表（容量测试用 push）。 */
const topicList: TopicInfo[] = [
  { name: '星纬发布会', audience: ['数码'], keywords: ['星纬', '发布会'], lifespan: 'topical', heat: 0.8 },
];
const topics = {
  all: () => topicList,
  get: (n?: string) => topicList.find((t) => t.name === n),
} as unknown as TopicRegistry;

/** 一个被驱动 NPC（handle npc_bot），供"在册也跳过"测试。 */
const entityMap = new Map<string, Entity>([
  ['bot1', { profile: { handle: 'npc_bot', userId: 'bot1', drivingMode: 'pure_sim' } } as unknown as Entity],
]);

/** 读某帖已排的级联反应行（用远未来当 simNow 把 pending 全捞出）。 */
function rowsFor(store: NpcStateStore, postId: string) {
  return store.listDueCascadeReactions(FAR, 1000).filter((r) => r.rootPostId === postId);
}

async function run(): Promise<void> {
  writeFileSync(path.join(worldDir, 'tuning.json'), JSON.stringify({
    aura: {
      checkIntervalRealMs: 0,
      scanLimitPerHandle: 20,
      tierPolicy: {
        realistic: { tier: 'low', reactionCount: [1, 1] },
        gentle: { tier: 'mid', reactionCount: [2, 2] },
        protagonist: { tier: 'high', reactionCount: [3, 3] },
      },
      firstDelaySimMin: { min: 1, max: 1 },
      delaySimMin: { min: 1, max: 1 },
      promote: { minFollowers: 100, minInteractions: 10, cooldownSimHours: 24, maxActiveTopics: 5 },
    },
    gm: { dailyMaxRuns: 5 },
  }), 'utf-8');
  const tuning = new TuningService(dataDir);
  tuning.load(WORLD);
  const store = new NpcStateStore(dataDir, tuning);
  store.setWorld(WORLD);
  const runtime = new WorldRuntime();

  const auraFile = path.join(worldDir, 'aura.json');
  writeFileSync(auraFile, JSON.stringify({ entries: {
    alice: 'gentle', hero: 'protagonist', plain: 'realistic', npc_bot: 'protagonist', vip: 'gentle',
  } }), 'utf-8');

  const watcher = new AuraWatcher(api, tuning, store, entityMap, runtime, topics, 'zh');

  console.log('A. 光环反应');
  // 首扫：各 handle 都先立水位、不排级联
  postsByHandle.alice = [{ id: 100, content: '早鸭', likeCount: 0, replyCount: 0 }];
  postsByHandle.hero = [{ id: 200, content: '起床', likeCount: 0, replyCount: 0 }];
  postsByHandle.plain = [{ id: 300, content: '困', likeCount: 0, replyCount: 0 }];
  postsByHandle.npc_bot = [{ id: 400, content: '底噪', likeCount: 0, replyCount: 0 }];
  await watcher.scan(SIM0, 1);
  ok(rowsFor(store, '100').length === 0 && store.getWorldKv('aura.wm.alice') === '100', 'A1 首扫只立水位、不排级联');
  ok(store.getWorldKv('aura.wm.npc_bot') === null, 'A2 被驱动号(npc_bot)整个跳过（连水位都不立）');

  // 新帖：alice 话题相关帖 → mid 档 2 条话题反应
  postsByHandle.alice = [{ id: 101, content: '星纬发布会翻车了', likeCount: 2, replyCount: 1 }, ...postsByHandle.alice];
  await watcher.scan(SIM0 + H, 2);
  const r101 = rowsFor(store, '101');
  ok(r101.length === 2, 'A3 gentle 档排 2 条反应（配额映射）');
  ok(r101.every((r) => r.tier === 'mid'), 'A4 gentle → mid 档');
  ok(r101.every((r) => r.topic === '星纬发布会' && !r.generic), 'A5 话题相关帖排话题反应（非通用）');
  ok(r101.every((r) => !r.poolOnly), 'A6 mid 档话题反应不强制模板（能领现写）');

  // hero 无话题帖 → high 档 3 条通用反应
  postsByHandle.hero = [{ id: 201, content: '今天好累啊随便说说', likeCount: 0, replyCount: 0 }, ...postsByHandle.hero];
  await watcher.scan(SIM0 + 2 * H, 3);
  const r201 = rowsFor(store, '201');
  ok(r201.length === 3 && r201.every((r) => r.tier === 'high'), 'A7 protagonist → high 档 3 条');
  ok(r201.every((r) => r.generic && !r.topic && !r.poolOnly), 'A8 无话题帖排通用反应（generic + 无话题；mid/high 不锁模板——可派半 LLM 实时写）');

  // plain 现实档 → low 档 1 条
  postsByHandle.plain = [{ id: 301, content: '摸鱼', likeCount: 0, replyCount: 0 }, ...postsByHandle.plain];
  await watcher.scan(SIM0 + 3 * H, 4);
  ok(rowsFor(store, '301').length === 1 && rowsFor(store, '301')[0]!.tier === 'low', 'A9 realistic → low 档（现实冷漠基线）');

  // 已见不重排
  const before = rowsFor(store, '101').length;
  await watcher.scan(SIM0 + 4 * H, 5);
  ok(rowsFor(store, '101').length === before, 'A10 已见帖不重排级联');

  console.log('B. 升格前置闸');
  profileByHandle.vip = { followerCount: 500, displayName: '大V' };
  // 首扫立水位
  postsByHandle.vip = [{ id: 500, content: '路过', likeCount: 0, replyCount: 0 }];
  await watcher.scan(SIM0 + 5 * H, 6);
  ok(readPromotionQueue(store).length === 0, 'B0 首扫不入队');

  // B1 互动不够（< 10）→ 不入队
  postsByHandle.vip = [{ id: 501, content: '星纬发布会我觉得', likeCount: 3, replyCount: 2, repostCount: 1 }, ...postsByHandle.vip];
  await watcher.scan(SIM0 + 6 * H, 7);
  ok(readPromotionQueue(store).length === 0, 'B1 真实互动不够（6 < 10）不入队');

  // B2 互动够但粉丝不够
  profileByHandle.vip = { followerCount: 50, displayName: '小号' };
  postsByHandle.vip = [{ id: 502, content: '发布会大瓜', likeCount: 20, replyCount: 5, repostCount: 3 }, ...postsByHandle.vip];
  await watcher.scan(SIM0 + 7 * H, 8);
  ok(readPromotionQueue(store).length === 0, 'B2 互动够但粉丝不够（50 < 100）不入队');

  // B3 都够 → 入队
  profileByHandle.vip = { followerCount: 800, displayName: '大V' };
  postsByHandle.vip = [{ id: 503, content: '星纬发布会实锤了', likeCount: 40, replyCount: 8, repostCount: 5 }, ...postsByHandle.vip];
  await watcher.scan(SIM0 + 8 * H, 9);
  const q = readPromotionQueue(store);
  ok(q.length === 1 && q[0]!.postId === '503', 'B3 粉丝+互动都够 → 入升格队列');
  ok(q[0]!.followers === 800 && q[0]!.interactions === 53 && q[0]!.authorName === '大V', 'B4 候选带粉丝/互动/昵称（盲评：只昵称+@handle）');

  // B5 冷却拦第二次
  postsByHandle.vip = [{ id: 504, content: '发布会后续', likeCount: 30, replyCount: 6, repostCount: 4 }, ...postsByHandle.vip];
  await watcher.scan(SIM0 + 9 * H, 10);
  ok(readPromotionQueue(store).length === 1, 'B5 冷却内不再入队（仍 1 条）');

  // B6 话题容量满 → 不入队（清冷却 + 撑满话题）
  store.setWorldKv('aura.lastPromoteAtSim', String(SIM0 - 999 * H));
  for (let i = 0; i < 5; i++) topicList.push({ name: `凑数${i}`, audience: [], keywords: [], lifespan: 'topical', heat: 0.1 });
  postsByHandle.vip = [{ id: 505, content: '又一个大瓜', likeCount: 50, replyCount: 9, repostCount: 6 }, ...postsByHandle.vip];
  await watcher.scan(SIM0 + 10 * H, 11);
  ok(readPromotionQueue(store).length === 1, 'B6 活跃话题超容量（6 ≥ 5）不再升格');
  topicList.length = 1; // 复原

  console.log('C. GM 弹升格队列');
  const calls: Array<{ trigger: StoryTrigger }> = [];
  const runner: StoryRunnerLike = {
    runNow: (_req, _simNow, trigger) => { calls.push({ trigger }); return Promise.resolve<StoryRunResponse>({ ok: true, applied: [], summary: 'ok' }); },
  };
  let realNow = Date.parse('2026-07-11T08:00:00');
  const gm = new GmDirector(tuning, store, dataDir, () => runner, () => realNow);
  writeFileSync(path.join(worldDir, 'gm.json'), JSON.stringify({ enabled: true }), 'utf-8');

  await gm.maybeWake(SIM0 + 11 * H); // 首轮只立基线
  // 队列里已有 503（B3 入队、后续被冷却/容量挡住没清）——GM 应弹它
  ok(readPromotionQueue(store).length >= 1, 'C0 升格队列非空（待 GM 消费）');
  const r = await gm.maybeWake(SIM0 + 12 * H);
  ok(r === 'humanPost', 'C1 有升格候选时触发 humanPost（优先于节律）');
  const t = calls[calls.length - 1]!.trigger;
  ok(t.kind === 'humanPost' && t.posts.some((p) => p.postId === '503'), 'C2 触发携带候选帖');
  ok(readPromotionQueue(store).length === 0, 'C3 成功运行后清空升格队列');

  // 关掉自动导演：新候选不被消费
  writeFileSync(path.join(worldDir, 'gm.json'), JSON.stringify({ enabled: false }), 'utf-8');
  store.setWorldKv('aura.lastPromoteAtSim', String(SIM0 - 999 * H));
  profileByHandle.solo = { followerCount: 900 };
  postsByHandle.solo = [{ id: 600, content: '底噪', likeCount: 0, replyCount: 0 }];
  writeFileSync(auraFile, JSON.stringify({ entries: { solo: 'realistic' } }), 'utf-8');
  await watcher.scan(SIM0 + 13 * H, 12); // 首扫立水位
  postsByHandle.solo = [{ id: 601, content: '星纬发布会独家', likeCount: 30, replyCount: 8, repostCount: 5 }, ...postsByHandle.solo];
  await watcher.scan(SIM0 + 14 * H, 13);
  store.setWorldKv(KV_LAST_STORY_RUN, String(SIM0 + 12 * H));
  const callsBefore = calls.length;
  await gm.maybeWake(SIM0 + 15 * H);
  ok(readPromotionQueue(store).length === 1 && calls.length === callsBefore, 'C4 自动导演关时升格队列不被消费（留待开启）');

  store.close?.();
  rmSync(worldDir, { recursive: true, force: true });
  console.log(`\nsmoke:aura ${failed === 0 ? 'ALL GREEN' : 'FAILED'} — ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => { console.error(err); process.exit(1); });
