import path from 'node:path';
import { rmSync, mkdirSync, writeFileSync } from 'node:fs';
import type { NpcProfile } from '@socialsim/shared';
import { loadConfig } from '../config.js';
import { TuningService } from '../tuning/tuning-service.js';
import { loadPools } from '../content-pool/pool-loader.js';
import { NpcStateStore } from '../state/npc-state-store.js';
import { EntityRegistry } from '../ecs/entity-registry.js';
import type { Entity, TickContext } from '../ecs/types.js';
import type { ApiClient } from '../api-client.js';
import { SIM_MS_PER_MINUTE, SIM_MS_PER_HOUR, req } from './sm/util.js';
import { inflatedTarget, type CountsFormulaTuning } from './counts-formula.js';
import { seedSyntheticFollowers, gainFollowers } from './followers.js';
import { judgeDeadPost } from './dead-post.js';
import { CountsWriteback } from './counts-writeback.js';

/**
 * L5-4 第一步计数注水冒烟（纯本地，自带 fixture 现写现清）：
 *  A 灌水公式——粉丝盘子主驱动 / 话题热度破圈 / 帖龄增长 / 真实互动加推 / 确定性 / 赞转比例 / 回复不入候选；
 *  B 合成粉丝——按档位确定性播种（落区间）+ 被赞/被友好回复增长；
 *  C 存储 v6——author_id 回读 / 顶层帖候选(root=self)只列顶层 / 已注入量绝对写回读一致；
 *  D 写回 System——推粉丝盘子 / 顶层帖注水正增量 / 幂等（同 simTime 二次不重复灌）/ 注水不自我放大（真实互动减已注入）；
 *  E 死帖判定——未到时不判 / 到时且真实互动 0 判死掉情绪 / 记忆去重 / 有真实互动不判（注水不算）。
 * 跑：npm run smoke:counts -w @socialsim/simulator
 */

let passed = 0, failed = 0;
function ok(cond: boolean, msg: string): void {
  if (cond) { passed++; console.log(`  PASS ${msg}`); }
  else { failed++; console.error(`  FAIL ${msg}`); }
}

const cfg = loadConfig();
const dataDir = cfg.dataDir;
const WORLD = 'counts-smoke';
const worldDir = path.join(dataDir, 'worlds', WORLD);
rmSync(worldDir, { recursive: true, force: true });
mkdirSync(worldDir, { recursive: true });
writeFileSync(path.join(worldDir, 'tuning.json'), JSON.stringify({
  counts: {
    writebackIntervalRealMs: 0, // 冒烟不节流
    activeWindowSimHours: 72,
    writebackMaxPostsPerRun: 200,
  },
  inventory: { stanceMix: { neutral: 1 } }, // F 组：立场抽取钉死 neutral，folded 领取可确定断言
}), 'utf-8');

const tuning = new TuningService(dataDir);
tuning.load(WORLD);
const store = new NpcStateStore(dataDir, tuning);
store.setWorld(WORLD);

const registry = new EntityRegistry();
function mk(userId: number, handle: string, archetype: NpcProfile['postingArchetype']): Entity {
  const profile: NpcProfile = {
    userId, handle, drivingMode: 'pure_sim', degradePolicy: 'degrade',
    alignment: { lawfulness: 0, morality: 0 },
    interests: [], factions: [], chronotype: 'balanced',
    ...(archetype ? { postingArchetype: archetype } : {}),
  };
  const e = registry.register({ userId: String(userId), displayName: handle, profile }, tuning);
  e.auth = { token: `tok:${userId}`, expiresAt: Date.now() + 3600_000 };
  return e;
}

const NOW = Date.parse('2026-07-05T12:00:00');
const c = req<CountsFormulaTuning>(tuning, 'counts');

class FakeApi {
  counts: Array<{ postId: string; deltas: { likeCount?: number; repostCount?: number; viewCount?: number; replyCount?: number } }> = [];
  followers: Array<{ userId: string; injected: number }> = [];
  created: Array<{ authorId: string; content: string; replyToId?: string; folded?: boolean }> = [];
  userPosts = new Map<string, Array<{ id: string; likeCount: number; replyCount: number }>>();
  async adminUpdateCounts(_t: string, postId: string, deltas: { likeCount?: number; repostCount?: number; viewCount?: number; replyCount?: number }): Promise<void> {
    this.counts.push({ postId, deltas });
  }
  async adminSetFollowerCount(_t: string, userId: string, injected: number): Promise<void> {
    this.followers.push({ userId, injected });
  }
  async adminCreatePost(_t: string, body: { authorId: string; content: string; replyToId?: string; folded?: boolean }): Promise<{ id: string }> {
    this.created.push(body);
    return { id: `f${this.created.length}` };
  }
  async getUserPosts(handle: string): Promise<{ items: Array<{ id: string; likeCount: number; replyCount: number }>; nextCursor: null }> {
    return { items: this.userPosts.get(handle) ?? [], nextCursor: null };
  }
}

function base(over: Partial<Parameters<typeof inflatedTarget>[0]>): Parameters<typeof inflatedTarget>[0] {
  return { followers: 10000, birthSceneHeat: 0, realLikes: 0, realReplies: 0, ageSimMs: 24 * SIM_MS_PER_HOUR, postId: 'fx', ...over };
}

async function run(): Promise<void> {
  console.log('A. 灌水公式');
  const t1 = inflatedTarget(base({}), c);
  const t1b = inflatedTarget(base({}), c);
  ok(t1.views === t1b.views && t1.likes === t1b.likes && t1.reposts === t1b.reposts, 'A1 同输入确定性一致');
  const kol = inflatedTarget(base({ followers: 60000 }), c);
  const lurker = inflatedTarget(base({ followers: 200 }), c);
  ok(kol.views > lurker.views * 50, `A2 粉丝盘子主驱动（KOL ${kol.views} ≫ 路人 ${lurker.views}）`);
  const hot = inflatedTarget(base({ birthSceneHeat: 3 }), c);
  ok(hot.views > t1.views, `A3 话题热度破圈（热 ${hot.views} > 冷 ${t1.views}）`);
  // velMult 封顶：荒谬的真实赞（注入被误当真实互动的跑飞现场）不再指数放大——与刚好到顶时同值、不爆。
  const atCap = inflatedTarget(base({ realLikes: (c.velMultCap - 1) / c.velPerLike }), c);
  const absurd = inflatedTarget(base({ realLikes: 1e15 }), c);
  ok(absurd.views === atCap.views && Number.isFinite(absurd.views), `A3b velMult 封顶：荒谬真实赞不指数跑飞（views 封在 ${absurd.views}）`);
  const older = inflatedTarget(base({ ageSimMs: 72 * SIM_MS_PER_HOUR }), c);
  const newer = inflatedTarget(base({ ageSimMs: 1 * SIM_MS_PER_HOUR }), c);
  ok(older.views > newer.views, `A4 随帖龄增长（老 ${older.views} > 新 ${newer.views}）`);
  const boosted = inflatedTarget(base({ realLikes: 50, realReplies: 20 }), c);
  ok(boosted.views > t1.views, `A5 真实互动算法加推（${boosted.views} > ${t1.views}）`);
  ok(t1.likes === Math.round(t1.views * c.likeRate) && t1.reposts === Math.round(t1.views * c.repostRate), 'A6 赞=浏览×点赞率、转=浏览×转发率');
  ok(inflatedTarget(base({ followers: 0 }), c).views === 0, 'A7 零粉丝盘子零曝光');

  console.log('B. 合成粉丝播种与增长');
  const kolE = mk(7001, 'kol_c', 'kol');
  const lurkE = mk(7002, 'lurk_c', 'lurker');
  seedSyntheticFollowers(kolE, tuning);
  seedSyntheticFollowers(lurkE, tuning);
  const [kMin, kMax] = req<Record<string, [number, number]>>(tuning, 'counts.followerDefaults').kol!;
  ok(kolE.flags.syntheticFollowers >= kMin && kolE.flags.syntheticFollowers <= kMax, `B1 KOL 播种落档位区间（${kolE.flags.syntheticFollowers}）`);
  ok(kolE.flags.syntheticFollowers > lurkE.flags.syntheticFollowers, 'B2 KOL 盘子 > 潜水号盘子');
  const kolE2 = mk(7001, 'kol_c', 'kol'); // 同 handle 重播种
  seedSyntheticFollowers(kolE2, tuning);
  ok(kolE2.flags.syntheticFollowers === kolE.flags.syntheticFollowers, 'B3 同 handle 播种确定性一致');
  const before = lurkE.flags.syntheticFollowers;
  gainFollowers(lurkE, 'like', tuning);
  gainFollowers(lurkE, 'friendlyReply', tuning);
  const g = req<{ perLike: number; perFriendlyReply: number }>(tuning, 'counts.followerGain');
  ok(Math.abs(lurkE.flags.syntheticFollowers - (before + g.perLike + g.perFriendlyReply)) < 1e-9, 'B4 被赞/被友好回复增长盘子');

  console.log('C. 存储 v6');
  store.putPostMeta({ postId: 'p1', authorId: '7001', rootId: 'p1', birthSceneHeat: 2, source: 'llm', createdAtSim: NOW - 10 * SIM_MS_PER_HOUR });
  store.putPostMeta({ postId: 'r1', authorId: '7001', rootId: 'p1', source: 'inventory', createdAtSim: NOW - 9 * SIM_MS_PER_HOUR }); // 回复：root≠self
  store.putPostMeta({ postId: 'old', authorId: '7001', rootId: 'old', createdAtSim: NOW - 200 * SIM_MS_PER_HOUR }); // 窗外
  ok(store.getPostMeta('p1')?.authorId === '7001', 'C1 author_id 回读');
  const windowStart = NOW - 72 * SIM_MS_PER_HOUR;
  const inflatable = store.listInflatablePosts(windowStart, 200);
  ok(inflatable.some((p) => p.postId === 'p1'), 'C2 顶层帖进候选');
  ok(!inflatable.some((p) => p.postId === 'r1'), 'C3 回复（root≠self）不进候选（回复不注水）');
  ok(!inflatable.some((p) => p.postId === 'old'), 'C4 活跃窗口外的帖不进候选');
  store.setInjectedCounts('p1', 12, 300, 3, 0);
  const back = store.listInflatablePosts(windowStart, 200).find((p) => p.postId === 'p1')!;
  ok(back.injectedLikes === 12 && back.injectedViews === 300 && back.injectedReposts === 3, 'C5 已注入量绝对写回读一致');
  store.setInjectedCounts('p1', 0, 0, 0, 0); // 复位，供 D 从零算

  console.log('D. 写回 System');
  const api = new FakeApi();
  api.userPosts.set('kol_c', [{ id: 'p1', likeCount: 0, replyCount: 0 }]);
  const wb = new CountsWriteback(tuning, store, api as unknown as ApiClient, 'admintok');
  const tick: TickContext = { simTime: NOW, tickNumber: 1, deltaMs: 0 };
  await wb.update([kolE], tick);
  ok(api.followers.some((f) => f.userId === '7001' && f.injected === Math.round(kolE.flags.syntheticFollowers)), 'D1 推送合成粉丝盘子（绝对）');
  const inj1 = api.counts.find((x) => x.postId === 'p1');
  ok(!!inj1 && (inj1.deltas.viewCount ?? 0) > 0, `D2 顶层帖注水正增量（views +${inj1?.deltas.viewCount}）`);
  const p1meta = store.listInflatablePosts(windowStart, 200).find((p) => p.postId === 'p1')!;
  ok(p1meta.injectedViews > 0 && p1meta.injectedViews === (inj1?.deltas.viewCount ?? -1), 'D3 累计已注入量落库 = 首轮增量');
  // 幂等 + 不自我放大：真站现在显示的赞 = 已注入赞，二次写回同 simTime → 目标不变、增量为 0。
  api.userPosts.set('kol_c', [{ id: 'p1', likeCount: p1meta.injectedLikes, replyCount: 0 }]);
  api.counts.length = 0;
  await wb.update([kolE], tick);
  ok(api.counts.length === 0, 'D4 幂等：同 simTime 二次不重复灌（且注水赞被当真实会自放大——已减去，未发生）');

  console.log('F. 折叠回复实体化（方案乙，v2 模板源）');
  // 高档串根 + 带话题标记 + 真实回复够垫底 → 注入回复数并把注入量实体化为折叠帖
  //（氛围号出面、正文由模板池零成本拼装——折叠区是凑数填充位，正对模板定位）。
  store.putPostMeta({ postId: 'pf', authorId: '7001', rootId: 'pf', birthSceneHeat: 1, source: 'llm', createdAtSim: NOW - 5 * SIM_MS_PER_HOUR, topic: { scene: '测试话题', bindings: {} } });
  store.upTierPost('pf', 'high');
  const fakeTopics = { get: (name: string) => (name === '测试话题' ? { name: '测试话题', audience: [] } : undefined) };
  let leaseCalls = 0;
  const fakeAmbient = {
    lease: async () => {
      leaseCalls++;
      return { profile: { userId: `90${leaseCalls}`, handle: `amb${leaseCalls}`, displayName: `路人${leaseCalls}` }, activity: { state: 'idle' } };
    },
    persist: () => {},
    recordPublished: () => {},
  };
  const fakeRuntime = { rngFor: () => () => 0.42, fragmentUsedWithin: () => false, noteFragmentsUsed: () => {} };
  const api2 = new FakeApi();
  api2.userPosts.set('kol_c', [{ id: 'pf', likeCount: 0, replyCount: 10 }]);
  // reply 模板池 fixture（复用全局 grammars/components；折叠正文从这里拼）。
  mkdirSync(path.join(worldDir, 'scene-pools'), { recursive: true });
  writeFileSync(path.join(worldDir, 'scene-pools', 'folded-fixture.json'), JSON.stringify({
    '通用回复-正常讨论': {
      dimensions: { 形态: 'reply', 模式: '正常讨论' }, allowedModes: ['pure_sim'],
      grammars: [{ ref: '正常讨论-短', weight: 1 }], fragments: { 作品主体: ['这个', '它'] },
    },
  }), 'utf-8');
  const pools = loadPools(dataDir, WORLD);
  const wb2 = new CountsWriteback(
    tuning, store, api2 as unknown as ApiClient, 'admintok',
    fakeTopics as never, fakeAmbient as never, fakeRuntime as never, 'zh', () => pools,
  );
  await wb2.update([kolE], tick);
  const pfInject = api2.counts.find((x) => x.postId === 'pf');
  ok(!!pfInject && (pfInject.deltas.replyCount ?? 0) === 4, `F1 高档串注入回复数（slice=min(10×0.4,30)=${pfInject?.deltas.replyCount}）`);
  const foldedCreated = api2.created.filter((x) => x.replyToId === 'pf');
  ok(foldedCreated.length === 4 && foldedCreated.every((x) => x.folded === true), `F2 注入量实体化为折叠帖（模板拼装，发 ${foldedCreated.length} 条）`);
  ok(new Set(foldedCreated.map((x) => x.authorId)).size === foldedCreated.length, 'F3 折叠帖作者为氛围号且一串不重号');
  ok(foldedCreated.every((x) => typeof x.content === 'string' && (x.content as string).length > 0), 'F4 折叠帖正文由模板池拼出（零成本凑数）');
  // 无话题标记的帖：注数字但不实体化（p1 无 topic，本轮它的 created 应为 0）。
  ok(!api2.created.some((x) => x.replyToId === 'p1'), 'F5 无话题标记的帖不实体化折叠帖');
  // 无 reply 模板池的世界：宁缺毋滥（数字仍是显示数、不发折叠帖）。
  store.putPostMeta({ postId: 'pf2', authorId: '7001', rootId: 'pf2', birthSceneHeat: 1, source: 'llm', createdAtSim: NOW - 5 * SIM_MS_PER_HOUR, topic: { scene: '测试话题', bindings: {} } });
  store.upTierPost('pf2', 'high');
  api2.userPosts.set('kol_c', [{ id: 'pf', likeCount: 0, replyCount: 10 }, { id: 'pf2', likeCount: 0, replyCount: 10 }]);
  const wb3 = new CountsWriteback(
    tuning, store, api2 as unknown as ApiClient, 'admintok',
    fakeTopics as never, fakeAmbient as never, fakeRuntime as never, 'zh', () => ({ components: {}, grammars: {}, pools: [] }),
  );
  await wb3.update([kolE], tick);
  ok(!api2.created.some((x) => x.replyToId === 'pf2'), 'F6 无 reply 模板池宁缺毋滥（只注数字不实体化）');

  console.log('E. 死帖判定');
  const deadE = mk(7003, 'dead_c', 'regular');
  const vBefore = deadE.mood.valence ?? 0;
  ok(judgeDeadPost(deadE, 'd1', 10 * SIM_MS_PER_MINUTE, 0, 0, NOW, tuning) === false, 'E1 未到判定时间不判死');
  ok((deadE.mood.valence ?? 0) === vBefore, 'E2 未判死不动情绪');
  ok(judgeDeadPost(deadE, 'd1', 60 * SIM_MS_PER_MINUTE, 0, 0, NOW, tuning) === true, 'E3 到时且真实互动 0 判死');
  ok((deadE.mood.valence ?? 0) < vBefore, `E4 死帖掉情绪（valence ${vBefore} → ${deadE.mood.valence?.toFixed(1)}）`);
  ok(judgeDeadPost(deadE, 'd1', 90 * SIM_MS_PER_MINUTE, 0, 0, NOW, tuning) === false, 'E5 已判过的帖记忆去重不重复判');
  ok(judgeDeadPost(deadE, 'd2', 60 * SIM_MS_PER_MINUTE, 3, 0, NOW, tuning) === false, 'E6 有真实互动不判死（注水不算，传入的是真实数）');

  store.close();
  rmSync(worldDir, { recursive: true, force: true });
  console.log(`\n计数注水冒烟：${passed} 通过 / ${failed} 失败`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => { console.error(err); process.exit(1); });
