import path from 'node:path';
import { rmSync, mkdirSync, writeFileSync } from 'node:fs';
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
import { PoolContentSource } from '../../content-source/pool-content-source.js';
import { ContentRouter } from '../../content-source/router.js';

/**
 * Phase 2 引擎冒烟（离线，不连社交站）：自带最小 fixture（不依赖任何预置世界）+ Mock ApiClient，
 * 验证 FSM→内容来源(模板)→发帖→sim_post_meta 落注解、浏览→点赞（回复改由级联配给）、状态机编排不抛。
 * 全部 fixture（npc-profiles + scene-pools，复用全局 grammars/components）现写现清，跑：
 *   npm run smoke:engine -w @socialsim/simulator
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
  getNotifications(): Promise<{ items: unknown[]; nextCursor: null }> {
    return Promise.resolve({ items: [], nextCursor: null }); // 送信员空扫（升档检测无外部互动）
  }
}

const cfg = loadConfig();
const dataDir = cfg.dataDir;
const SMOKE = 'phase2-smoke';
const smokeDir = path.join(dataDir, 'worlds', SMOKE);
rmSync(smokeDir, { recursive: true, force: true });

// —— 写自带 fixture：2 个同阵营（原神）pure_sim NPC + 场景池（复用全局 grammars/components）——
mkdirSync(path.join(smokeDir, 'scene-pools'), { recursive: true });
const profiles: NpcProfile[] = [
  { userId: 8001, handle: 'genshin_a', drivingMode: 'pure_sim', degradePolicy: 'degrade', alignment: { lawfulness: -40, morality: -20 }, interests: ['原神'], factions: ['原神'], chronotype: 'balanced', postingArchetype: 'kol' },
  { userId: 8002, handle: 'genshin_b', drivingMode: 'pure_sim', degradePolicy: 'degrade', alignment: { lawfulness: 30, morality: 40 }, interests: ['原神'], factions: ['原神'], chronotype: 'balanced', postingArchetype: 'active' },
];
writeFileSync(path.join(smokeDir, 'npc-profiles.json'), JSON.stringify({ profiles }), 'utf-8');
writeFileSync(path.join(smokeDir, 'scene-pools', 'fixture.json'), JSON.stringify({
  '原神讨论-短': {
    dimensions: { 形态: 'standalone', 作品: '原神' }, allowedModes: ['pure_sim'],
    grammars: [{ ref: '讨论顶层式', weight: 1 }],
    fragments: { 主体: ['雷神', '芙宁娜', '新角色'], 卖点: ['演出', '建模', '手感'], 黑点: ['卡池', '数值'] },
  },
  '通用回复-正常讨论': {
    dimensions: { 形态: 'reply', 模式: '正常讨论' }, allowedModes: ['pure_sim'],
    grammars: [{ ref: '正常讨论-短', weight: 1 }], fragments: { 作品主体: ['这个', '它', '这版本'] },
  },
  '通用回复-吹捧': {
    dimensions: { 形态: 'reply', 模式: '吹捧' }, allowedModes: ['pure_sim'],
    grammars: [{ ref: '吹捧-短', weight: 1 }], fragments: { 作品主体: ['这个', '它'] },
  },
}), 'utf-8');

const tuning = new TuningService(dataDir);
tuning.load(SMOKE);
const pools = loadPools(dataDir, SMOKE);
const rivals: FactionRivals = DEFAULT_FACTION_RIVALS; // 同阵营场景无需对立表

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
const contentSource = new ContentRouter({ pool: new PoolContentSource() });
const ctxAt = (simNow: number, tick: number): EngineCtx => ({
  api: api as unknown as ApiClient, tuning, dataDir: '', trace, store, pools: () => pools, contentSource, view, runtime, entityMap, rivals,
  statusQueue: null, rpRounds: null,
  simNow, tickNumber: tick, log: () => {},
});

async function run(): Promise<void> {
  // 1) 直接驱动发帖：每个 pure_sim 号经内容来源(模板)组装并发一条顶层帖。
  api.now = SIM0;
  await view.refresh(25);
  let composed = 0;
  for (const e of entities) {
    const r = runtime.rngFor(e.profile.handle, 1);
    if (await composeTopPost(e, ctxAt(SIM0, 1), r)) composed++;
  }
  ok(composed >= 1, `发帖：${composed} 个号经内容来源接口发出顶层帖`);
  const standalone = api.posts.filter((p) => p.replyToId == null).length;
  ok(standalone >= 1, `真站出现 ${standalone} 条顶层帖`);

  const db = new Database(path.join(smokeDir, 'npc-state.db'), { readonly: true });
  const metaCount = (db.prepare('SELECT COUNT(*) AS c FROM sim_post_meta').get() as { c: number }).c;
  const withScene = (db.prepare("SELECT COUNT(*) AS c FROM sim_post_meta WHERE scene IS NOT NULL").get() as { c: number }).c;
  db.close();
  ok(metaCount >= 1, `sim_post_meta 落 ${metaCount} 条`);
  ok(withScene >= 1, `自帖带 scene 注解 ${withScene} 条`);

  // 2) 浏览→点赞：L5-4 起浏览只顺手点赞（顶层帖下的回复量改由推送级联配给，见 cascade.smoke）。
  //    驱动各号浏览直到出现一个赞、且不产生任何回复（回复不再来自浏览）。
  let liked = false;
  for (let i = 0; i < 60 && !liked; i++) {
    await view.refresh(25);
    for (const e of entities) {
      const r = runtime.rngFor(e.profile.handle, 200 + i);
      await browseAndReact(e, ctxAt(SIM0 + i * 60_000, 200 + i), r);
      if (api.posts.some((p) => p.likeCount > 0)) { liked = true; break; }
    }
  }
  ok(liked, '浏览后产生点赞');
  ok(!api.posts.some((p) => p.replyToId != null), '浏览不再自发回帖（回复改由级联配给）');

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
