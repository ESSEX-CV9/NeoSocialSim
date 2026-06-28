import path from 'node:path';
import { rmSync, readFileSync } from 'node:fs';
import Database from 'better-sqlite3';
import type { NpcProfile } from '@socialsim/shared';
import { loadConfig } from '../../config.js';
import { TuningService } from '../../tuning/tuning-service.js';
import { loadPools } from '../../content-pool/pool-loader.js';
import { EntityRegistry } from '../../ecs/entity-registry.js';
import { NpcStateStore } from '../../state/npc-state-store.js';
import { TraceSink } from '../../trace/trace-sink.js';
import type { ApiClient } from '../../api-client.js';
import type { Entity } from '../../ecs/types.js';
import { WorldView } from './world-view.js';
import { WorldRuntime } from './world-runtime.js';
import { DEFAULT_FACTION_RIVALS, type FactionRivals } from './faction-rivals.js';
import { StateMachineSystem } from '../state-machine-system.js';
import { composeTopPost } from './posting.js';
import { browseAndReact } from './reply.js';
import type { EngineCtx } from './engine-ctx.js';

/**
 * Phase 2 引擎冒烟（离线，不连社交站）：用 tech-sim 的真实池/档案/对立表 + Mock ApiClient，
 * 验证 FSM→组装→发帖→sim_post_meta 落注解、浏览→回复挂父帖、状态机编排不抛。
 * 内态/注解写隔离的 phase2-smoke 库（不碰 tech-sim）。跑：npm run smoke:engine -w @socialsim/simulator
 */

let passed = 0, failed = 0;
function ok(cond: boolean, msg: string): void {
  if (cond) { passed++; console.log(`  PASS ${msg}`); }
  else { failed++; console.error(`  FAIL ${msg}`); }
}

/** 内存假社交站：实现引擎用到的 ApiClient 子集。token 形如 tok:<userId> 以推作者。 */
interface FakePost { id: string; authorId: string; content: string; replyToId: string | null; createdAt: number; likeCount: number; replyCount: number; viewCount: number; }
class FakeApi {
  posts: FakePost[] = [];
  now = 0;
  private seq = 0;
  private pv(p: FakePost) {
    return { id: p.id, author: { id: Number(p.authorId) }, authorId: Number(p.authorId), content: p.content, replyToId: p.replyToId, quoteOfId: null, createdAt: p.createdAt, likeCount: p.likeCount, replyCount: p.replyCount, viewCount: p.viewCount };
  }
  getTimeline(_t: string | undefined, limit: number): Promise<{ items: unknown[]; nextCursor: null }> {
    const top = this.posts.filter((p) => p.replyToId == null).slice(-limit).reverse();
    return Promise.resolve({ items: top.map((p) => ({ type: 'post', post: this.pv(p), repostedBy: null, activityAt: p.createdAt })), nextCursor: null });
  }
  getPost(id: string): Promise<unknown> {
    const p = this.posts.find((x) => x.id === id);
    return Promise.resolve(p ? { post: this.pv(p) } : {});
  }
  getPostReplies(postId: string, limit: number): Promise<{ items: unknown[]; nextCursor: null }> {
    const r = this.posts.filter((p) => String(p.replyToId) === String(postId)).slice(0, limit);
    return Promise.resolve({ items: r.map((p) => this.pv(p)), nextCursor: null });
  }
  createPost(token: string, content: string, replyToId?: string): Promise<{ id: string }> {
    const authorId = token.replace('tok:', '');
    const id = `m${++this.seq}`;
    this.posts.push({ id, authorId, content, replyToId: replyToId ?? null, createdAt: this.now, likeCount: 0, replyCount: 0, viewCount: 0 });
    if (replyToId) { const par = this.posts.find((p) => p.id === replyToId); if (par) par.replyCount++; }
    return Promise.resolve({ id });
  }
  likePost(_token: string, postId: string): Promise<void> {
    const p = this.posts.find((x) => x.id === postId); if (p) p.likeCount++; return Promise.resolve();
  }
}

const cfg = loadConfig();
const dataDir = cfg.dataDir;
const REF = 'tech-sim';
const SMOKE = 'phase2-smoke';
const smokeDir = path.join(dataDir, 'worlds', SMOKE);
rmSync(smokeDir, { recursive: true, force: true });

const tuning = new TuningService(dataDir);
tuning.load(REF);
const pools = loadPools(dataDir, REF);
let rivals: FactionRivals = DEFAULT_FACTION_RIVALS;
try { rivals = JSON.parse(readFileSync(path.join(dataDir, 'worlds', REF, 'rivals.json'), 'utf-8')) as FactionRivals; } catch { /* default */ }
const profiles = (JSON.parse(readFileSync(path.join(dataDir, 'worlds', REF, 'npc-profiles.json'), 'utf-8')) as { profiles: NpcProfile[] }).profiles;

const trace = new TraceSink(dataDir);
trace.setWorld(SMOKE);
const store = new NpcStateStore(dataDir, tuning);
store.setWorld(SMOKE);

const registry = new EntityRegistry();
for (const p of profiles) {
  const e = registry.register({ userId: String(p.userId), displayName: p.handle, profile: p }, tuning);
  e.auth = { token: `tok:${p.userId}`, expiresAt: Date.now() + 3600_000 };
}
const entities = registry.getAll();
const entityMap = new Map<string, Entity>(entities.map((e) => [e.id, e]));

const SIM0 = 1_700_000_000_000;
store.loadInto(entities, SIM0, 1);

const api = new FakeApi();
const runtime = new WorldRuntime();
const view = new WorldView(api as unknown as ApiClient, store);
const ctxAt = (simNow: number, tick: number): EngineCtx => ({
  api: api as unknown as ApiClient, tuning, trace, store, pools: () => pools, view, runtime, entityMap, rivals,
  simNow, tickNumber: tick, log: () => {},
});

async function run(): Promise<void> {
  // 1) 直接驱动发帖：每个 pure_sim/half_llm 号组装并发一条顶层帖（pure_llm 顶层池不准用、会跳过）。
  api.now = SIM0;
  await view.refresh(25);
  let composed = 0;
  for (const e of entities) {
    const r = runtime.rngFor(e.profile.handle, 1);
    if (await composeTopPost(e, ctxAt(SIM0, 1), r)) composed++;
  }
  ok(composed >= 1, `发帖：${composed} 个号发出顶层帖`);
  const standalone = api.posts.filter((p) => p.replyToId == null).length;
  ok(standalone >= 1, `真站出现 ${standalone} 条顶层帖`);

  // sim_post_meta：自帖注解（scene/topic/rootId）落库。
  const db = new Database(path.join(smokeDir, 'npc-state.db'), { readonly: true });
  const metaCount = (db.prepare('SELECT COUNT(*) AS c FROM sim_post_meta').get() as { c: number }).c;
  const withScene = (db.prepare("SELECT COUNT(*) AS c FROM sim_post_meta WHERE scene IS NOT NULL").get() as { c: number }).c;
  db.close();
  ok(metaCount >= 1, `sim_post_meta 落 ${metaCount} 条`);
  ok(withScene >= 1, `自帖带 scene 注解 ${withScene} 条`);

  // 2) 浏览→回复挂父帖：刷新 feed（已有帖），驱动各号浏览直到出现一条回复。
  let replied = false;
  for (let i = 0; i < 60 && !replied; i++) {
    await view.refresh(25);
    for (const e of entities) {
      e.flags.seen.clear();
      const r = runtime.rngFor(e.profile.handle, 200 + i);
      await browseAndReact(e, ctxAt(SIM0 + i * 60_000, 200 + i), r);
      if (api.posts.some((p) => p.replyToId != null)) { replied = true; break; }
    }
  }
  ok(replied, '浏览后产生回复（挂在父帖下）');
  if (replied) {
    const reply = api.posts.find((p) => p.replyToId != null)!;
    ok(api.posts.some((p) => p.id === reply.replyToId), '回复的 replyToId 指向真实父帖');
  }

  // 3) 编排器冒烟：强制 Browsing + 高精力，跑 30 tick，断言不抛、世界继续推进。
  for (const e of entities) { e.activity = { state: 'Browsing', enteredAt: SIM0 }; e.mood.energy = 95; e.mood.boredom = 95; }
  const sys = new StateMachineSystem(api as unknown as ApiClient, tuning, trace, store, () => pools, entityMap, runtime, rivals);
  const before = api.posts.length;
  let threw = false;
  try {
    for (let t = 1; t <= 30; t++) {
      api.now = SIM0 + t * 300_000;
      await sys.update(entities, { simTime: SIM0 + t * 300_000, tickNumber: 1000 + t, deltaMs: 300_000 });
    }
  } catch (err) { threw = true; console.error('  orchestrator threw:', err); }
  ok(!threw, '状态机编排 30 tick 未抛异常');
  ok(api.posts.length >= before, `编排后帖子数不减（${before}→${api.posts.length}）`);

  // trace 落盘：有内容/互动事件。
  const tdb = new Database(path.join(smokeDir, 'sim-trace.db'), { readonly: true });
  const traceCount = (tdb.prepare('SELECT COUNT(*) AS c FROM trace_event').get() as { c: number }).c;
  tdb.close();
  ok(traceCount >= 1, `sim-trace.db 落 ${traceCount} 条轨迹`);
}

run()
  .catch((err) => { console.error(err); failed++; })
  .finally(() => {
    store.close();
    trace.close();
    rmSync(smokeDir, { recursive: true, force: true });
    console.log(`\n${failed === 0 ? 'OK' : 'FAILED'} — ${passed} passed, ${failed} failed`);
    process.exit(failed === 0 ? 0 : 1);
  });
