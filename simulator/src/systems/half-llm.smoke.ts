import path from 'node:path';
import { rmSync, mkdirSync, writeFileSync } from 'node:fs';
import type { LoadedPools, NpcProfile } from '@socialsim/shared';
import { loadConfig } from '../config.js';
import { TuningService } from '../tuning/tuning-service.js';
import { EntityRegistry } from '../ecs/entity-registry.js';
import type { Entity } from '../ecs/types.js';
import type { ApiClient } from '../api-client.js';
import { NpcStateStore } from '../state/npc-state-store.js';
import { TraceSink } from '../trace/trace-sink.js';
import { WorldView } from './sm/world-view.js';
import { WorldRuntime } from './sm/world-runtime.js';
import { DEFAULT_FACTION_RIVALS } from './sm/faction-rivals.js';
import type { EngineCtx } from './sm/engine-ctx.js';
import type { ContentRequest, ContentSource, RenderedContent } from '../content-source/types.js';
import { ContentRouter } from '../content-source/router.js';
import { buildTask } from '../content-source/llm-content-source.js';
import { loadFormsFor, recordFormUse, samplePostForm } from './sm/forms.js';
import { composeTopPost } from './sm/posting.js';
import { accumulateStatusEvent, type StatusWritebackQueue } from './status-writeback-queue.js';
import { req } from './sm/util.js';

/**
 * L5-1 半 LLM 完整管线与形态抽样冒烟（纯本地，自带 fixture 现写现清）：
 *  A 形态抽样——注册表两层合并 / 种子化确定性 / 角色禁用类别 / 专属类别 / 篇幅与配图取值 / 近期降权 / 记录上限；
 *  B 任务块——半 LLM 带形态行与配图行、纯 LLM 不带指令；
 *  C 路由——纯 LLM 不碰池、半 LLM silent 跳过 / degrade 退模板池（机制级不碰库存）、pure_sim 库存主路池兜底；
 *  D Status 门——half_llm 事件进待回写列表（pure_sim 不进）；
 *  E composeTopPost 集成——动作请求带形态、LLM 产出记近期形态、降级落模板不记、内态持久化往返。
 * 跑：npm run smoke:halfllm -w @socialsim/simulator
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
  posts: Array<{ text: string; mediaIds?: string[] }> = [];
  createPost(_t: string, text: string, _replyToId?: string, _quoteOfId?: string, mediaIds?: string[]): Promise<{ id: string }> {
    this.posts.push({ text, ...(mediaIds ? { mediaIds } : {}) });
    return Promise.resolve({ id: `p${this.posts.length}` });
  }
  getTimeline(): Promise<{ items: unknown[]; nextCursor: null }> { return Promise.resolve({ items: [], nextCursor: null }); }
}

const cfg = loadConfig();
const dataDir = cfg.dataDir;
const WORLD = 'halfllm-smoke';
const worldDir = path.join(dataDir, 'worlds', WORLD);
rmSync(worldDir, { recursive: true, force: true });
mkdirSync(worldDir, { recursive: true });

// 角色覆盖 fixture：禁用 碎碎念、加专属类别 打卡（全字段、必配图 2–3 张、一句话）。
writeFileSync(path.join(worldDir, 'post-form-overrides.json'), JSON.stringify({
  hana_h: {
    '碎碎念': { weight: 0 },
    '打卡': { weight: 3, desc: '每日打卡帖', length: { '一句话': 1 }, mediaProb: 1, mediaCount: [2, 3] },
  },
}), 'utf-8');

const tuning = new TuningService(dataDir);
tuning.load(WORLD);
const store = new NpcStateStore(dataDir, tuning);
store.setWorld(WORLD);
const trace = new TraceSink(dataDir);
trace.setWorld(WORLD);

const registry = new EntityRegistry();
function mk(userId: number, handle: string, drivingMode: NpcProfile['drivingMode'], degradePolicy: NpcProfile['degradePolicy']): Entity {
  const profile: NpcProfile = {
    userId, handle, drivingMode, degradePolicy,
    alignment: { lawfulness: 0, morality: 0 }, interests: ['cos'], factions: ['coser'], chronotype: 'balanced',
  };
  const e = registry.register({ userId: String(userId), displayName: handle, profile }, tuning);
  e.auth = { token: `tok:${userId}`, expiresAt: Date.now() + 3600_000 };
  return e;
}
const half = mk(9501, 'hana_h', 'half_llm', 'degrade');
const halfSilent = mk(9502, 'mute_h', 'half_llm', 'silent');
const pureSim = mk(9503, 'plain_s', 'pure_sim', 'degrade');
const pureLlm = mk(9504, 'star_l', 'pure_llm', 'silent');

const NOW = Date.parse('2026-07-04T21:00:00');

// —— 内容来源打桩 ——
const calls: string[] = [];
function stub(name: string, out: RenderedContent | null): ContentSource {
  return { render: () => { calls.push(name); return Promise.resolve(out); } };
}
const llmHit = stub('llm', { text: 'LLM 文', source: 'llm' });
const llmNull = stub('llm', null);
const poolHit = stub('pool', { text: '模板文', source: 'pool' });
const invHit = stub('inv', { text: '库存文', source: 'inventory' });
const invNull = stub('inv', null);
const dummyCtx = {} as EngineCtx;
const dummyReq = (e: Entity): ContentRequest => ({ entity: e, shape: 'standalone' });
const rng0 = mulberry32(7);

async function run(): Promise<void> {
  console.log('A. 形态抽样');
  const merged = loadFormsFor(half, dataDir, WORLD);
  ok(merged.some((c) => c.name === '打卡'), 'A1a 角色专属类别并入生效表');
  ok(merged.find((c) => c.name === '碎碎念')?.weight === 0, 'A1b 角色覆盖 weight=0 生效');

  const s1 = samplePostForm(half, mulberry32(42), tuning, dataDir);
  const s2 = samplePostForm(half, mulberry32(42), tuning, dataDir);
  ok(!!s1 && JSON.stringify(s1) === JSON.stringify(s2), 'A2 同种子抽样结果可复现');

  const N = 400;
  const seen = new Map<string, number>();
  const rngA = mulberry32(9);
  for (let i = 0; i < N; i++) {
    const s = samplePostForm(half, rngA, tuning, dataDir);
    if (s) seen.set(s.category, (seen.get(s.category) ?? 0) + 1);
  }
  ok(!seen.has('碎碎念'), 'A3 禁用类别（weight=0）永不抽中');
  ok((seen.get('打卡') ?? 0) > 0, 'A4 专属类别可被抽中');

  let daka = null as ReturnType<typeof samplePostForm>;
  const rngB = mulberry32(11);
  for (let i = 0; i < 200 && daka?.category !== '打卡'; i++) daka = samplePostForm(half, rngB, tuning, dataDir);
  ok(daka?.category === '打卡' && daka.lengthTier === '一句话', 'A5a 篇幅档按类别分布取值');
  ok(daka !== null && daka.mediaCount >= 2 && daka.mediaCount <= 3, 'A5b 配图张数在区间内（mediaProb=1 必配）');

  // 近期降权：塞满「吐槽」后其抽中次数应明显低于空记录时（同一种子序列）。
  const countWith = (recent: string[]): number => {
    half.recentForms = [...recent];
    const rng = mulberry32(21);
    let n = 0;
    for (let i = 0; i < N; i++) if (samplePostForm(half, rng, tuning, dataDir)?.category === '吐槽') n++;
    return n;
  };
  const base = countWith([]);
  const damped = countWith(['吐槽', '吐槽', '吐槽', '吐槽', '吐槽']);
  ok(damped < base, `A6 近期形态降权生效（${base} → ${damped}）`);

  half.recentForms = [];
  const window = req<number>(tuning, 'forms.recentWindow');
  for (let i = 0; i < window + 5; i++) recordFormUse(half, `c${i}`, tuning);
  ok(half.recentForms.length === window, `A7 形态记录封顶 forms.recentWindow=${window}`);
  half.recentForms = [];

  ok(samplePostForm(half, rng0, tuning, '') === null, 'A8 注册表缺失时返回 null（不阻塞发帖）');

  console.log('B. 任务块');
  const bHalf = buildTask({ entity: half, shape: 'standalone', form: { category: '打卡', desc: '每日打卡帖', lengthTier: '一句话' }, media: { count: 2 } });
  ok(bHalf.includes('Form: 打卡') && bHalf.includes('length: 一句话'), 'B1 半 LLM 任务块带形态指令行');
  ok(bHalf.includes('Attach about 2 image(s)'), 'B2 配图行与形态抽样张数一致');
  const bPure = buildTask({ entity: pureLlm, shape: 'standalone' });
  ok(!bPure.includes('Form:') && bPure.includes('posting moments'), 'B3 纯 LLM 任务块不带形态指令');

  console.log('C. 内容来源路由');
  calls.length = 0;
  ok((await new ContentRouter({ pool: poolHit }).render(dummyReq(pureLlm), dummyCtx, rng0)) === null && !calls.includes('pool'),
    'C1 纯 LLM 无 llm 实现→null，不碰模板池');
  calls.length = 0;
  ok((await new ContentRouter({ pool: poolHit, llm: llmNull }).render(dummyReq(pureLlm), dummyCtx, rng0)) === null && !calls.includes('pool'),
    'C2 纯 LLM 产不出→null，不降级（没有可退的档）');
  calls.length = 0;
  ok((await new ContentRouter({ pool: poolHit, llm: llmNull }).render(dummyReq(halfSilent), dummyCtx, rng0)) === null && !calls.includes('pool'),
    'C3 半 LLM silent：产不出即跳过，不碰池');
  calls.length = 0;
  const c4 = await new ContentRouter({ pool: poolHit, llm: llmNull }).render(dummyReq(half), dummyCtx, rng0);
  ok(c4?.source === 'pool', 'C4 半 LLM degrade：LLM 产不出退模板池');
  calls.length = 0;
  const c5 = await new ContentRouter({ pool: poolHit, llm: llmNull, inventory: invHit }).render(dummyReq(half), dummyCtx, rng0);
  ok(c5?.source === 'pool' && !calls.includes('inv'), 'C5 半 LLM degrade：库存实现在场也不碰（降级链无库存档）');
  calls.length = 0;
  const c6 = await new ContentRouter({ pool: poolHit, llm: llmHit }).render(dummyReq(half), dummyCtx, rng0);
  ok(c6?.source === 'llm' && !calls.includes('pool'), 'C6 半 LLM 常规：实时生成');
  calls.length = 0;
  const c7 = await new ContentRouter({ pool: poolHit, inventory: invHit }).render(dummyReq(pureSim), dummyCtx, rng0);
  ok(c7?.source === 'inventory' && !calls.includes('pool'), 'C7 纯模拟器：库存主路');
  calls.length = 0;
  const c8 = await new ContentRouter({ pool: poolHit, inventory: invNull }).render(dummyReq(pureSim), dummyCtx, rng0);
  ok(c8?.source === 'pool', 'C8 纯模拟器：库存无货落模板兜底');

  console.log('D. Status 门');
  const fakeQueue = {} as StatusWritebackQueue;
  const ev = { kind: 'reply_received' as const, simTime: NOW, description: '有人回了你' };
  half.flags.pendingStatusEvents = [];
  accumulateStatusEvent(half, ev, fakeQueue, tuning);
  ok(half.flags.pendingStatusEvents.length === 1, 'D1 half_llm 事件进待回写列表（完整管线含 Status）');
  pureSim.flags.pendingStatusEvents = [];
  accumulateStatusEvent(pureSim, ev, fakeQueue, tuning);
  ok(pureSim.flags.pendingStatusEvents.length === 0, 'D2 pure_sim 不进（引擎直接消费数值，无 Status agent）');
  pureLlm.flags.pendingStatusEvents = [];
  accumulateStatusEvent(pureLlm, ev, fakeQueue, tuning);
  ok(pureLlm.flags.pendingStatusEvents.length === 1, 'D3 pure_llm 照常进');

  console.log('E. composeTopPost 集成（half_llm）');
  const api = new FakeApi();
  const captured: ContentRequest[] = [];
  let nextOut: RenderedContent = { text: '生成文', source: 'llm' };
  const spySource: ContentSource = { render: (r) => { captured.push(r); return Promise.resolve(nextOut); } };
  const ctx: EngineCtx = {
    api: api as unknown as ApiClient, tuning, dataDir, trace, store, pools: () => ({} as LoadedPools),
    contentSource: spySource, view: new WorldView(api as unknown as ApiClient, store),
    runtime: new WorldRuntime(), entityMap: new Map([[half.id, half]]), rivals: DEFAULT_FACTION_RIVALS,
    statusQueue: null, rpRounds: null, simNow: NOW, tickNumber: 1, log: () => {},
  };
  const posted = await composeTopPost(half, ctx, mulberry32(5));
  ok(posted && api.posts.length === 1, 'E1 半 LLM 发帖走内容来源并真提交');
  const reqSeen = captured[0];
  ok(!!reqSeen?.form && typeof reqSeen.form.category === 'string' && !!reqSeen.form.lengthTier, 'E2 动作请求带引擎抽样的形态指令');
  ok(half.recentForms.length === 1 && half.recentForms[0] === reqSeen?.form?.category, 'E3 LLM 产出记近期形态');

  nextOut = { text: '模板文', source: 'pool' };
  const before = [...half.recentForms];
  await composeTopPost(half, ctx, mulberry32(6));
  ok(half.recentForms.length === before.length, 'E4 降级落模板不记形态（模板有自己的体裁挑选）');

  // 持久化往返：flush → 新实体 loadInto → recentForms 恢复。
  store.flush([half], NOW, true);
  const half2 = mk(9501, 'hana_h', 'half_llm', 'degrade');
  store.loadInto([half2], NOW, 1);
  ok(JSON.stringify(half2.recentForms) === JSON.stringify(half.recentForms), 'E5 近期形态随内态持久化往返');

  console.log(`\n${passed} passed, ${failed} failed`);
  store.close();
  trace.close();
  rmSync(worldDir, { recursive: true, force: true });
  if (failed > 0) process.exit(1);
}

void run();
