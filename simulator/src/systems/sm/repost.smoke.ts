import path from 'node:path';
import { rmSync, mkdirSync, writeFileSync } from 'node:fs';
import type { NpcProfile, LoadedPools } from '@socialsim/shared';
import type { ContentSource } from '../../content-source/types.js';
import { loadConfig } from '../../config.js';
import { TuningService } from '../../tuning/tuning-service.js';
import { EntityRegistry } from '../../ecs/entity-registry.js';
import { NpcStateStore } from '../../state/npc-state-store.js';
import { TraceSink } from '../../trace/trace-sink.js';
import type { ApiClient } from '../../api-client.js';
import type { Entity } from '../../ecs/types.js';
import type { EngineCtx } from './engine-ctx.js';
import type { WorldView, WorldPost } from './world-view.js';
import { WorldRuntime } from './world-runtime.js';
import { DEFAULT_FACTION_RIVALS } from './faction-rivals.js';
import { applyInteraction } from './relationship.js';
import { browseAndReact, doRepost, tryCascadeRepost } from './reply.js';
import { roundToolDefs, ROUND_MECHANICS } from '../rp-round.js';

/**
 * 转发行为冒烟（纯本地，fixture 现写现清，零网络）：
 *  A doRepost（写真站/记账/关系冲量/被转者涨粉+近身事件/幂等/不转自己）；
 *  B tryCascadeRepost 级联位守门（对家场景不转/好感为负不转/正常转）；
 *  C 浏览顺手转（对胃口的帖真转出去、对家的帖不转）；
 *  D RP 回合工具面（repost_post 注册与玩法块提及、与 submit_quote 的分工写进说明）。
 * 跑：npm run smoke:repost -w @socialsim/simulator
 */

let passed = 0, failed = 0;
function ok(cond: boolean, msg: string): void {
  if (cond) { passed++; console.log(`  PASS ${msg}`); }
  else { failed++; console.error(`  FAIL ${msg}`); }
}

const cfg = loadConfig();
const dataDir = cfg.dataDir;
const WORLD = 'repost-smoke';
const worldDir = path.join(dataDir, 'worlds', WORLD);
rmSync(worldDir, { recursive: true, force: true });
mkdirSync(worldDir, { recursive: true });

const profiles: NpcProfile[] = [
  { userId: 9101, handle: 'ra', drivingMode: 'pure_sim', degradePolicy: 'degrade', alignment: { lawfulness: 0, morality: 0 }, interests: ['原神'], factions: ['原神'], chronotype: 'balanced' },
  { userId: 9102, handle: 'rb', drivingMode: 'pure_sim', degradePolicy: 'degrade', alignment: { lawfulness: 0, morality: 0 }, interests: ['原神'], factions: ['原神'], chronotype: 'balanced' },
];
writeFileSync(path.join(worldDir, 'npc-profiles.json'), JSON.stringify({ profiles }), 'utf-8');

class FakeApi {
  repostCalls: Array<{ token: string; postId: string }> = [];
  likeCalls: string[] = [];
  repost(token: string, postId: string): Promise<void> {
    this.repostCalls.push({ token, postId });
    return Promise.resolve();
  }
  likePost(_t: string, postId: string): Promise<void> {
    this.likeCalls.push(postId);
    return Promise.resolve();
  }
}

const tuning = new TuningService(dataDir);
tuning.load(WORLD);
const trace = new TraceSink(dataDir);
trace.setWorld(WORLD);
const store = new NpcStateStore(dataDir, tuning);
store.setWorld(WORLD);

const registry = new EntityRegistry();
for (const p of profiles) {
  const e = registry.register({ userId: String(p.userId), displayName: p.handle, profile: p }, tuning);
  e.auth = { token: `tok:${p.userId}`, expiresAt: Date.now() + 3600_000 };
}
const [ra, rb] = registry.getAll() as [Entity, Entity];
const entityMap = new Map<string, Entity>(registry.getAll().map((e) => [e.id, e]));

const SIM0 = 1_700_000_000_000;
const api = new FakeApi();
const runtime = new WorldRuntime();

const mkPost = (id: string, authorId: string, scene: string, text = '一条帖'): WorldPost => ({
  id, authorId, authorHandle: `u${authorId}`, text, shape: 'standalone', createdAt: SIM0, rootId: id, scene,
  viewCount: 0, likeCount: 0, replyCount: 0,
} as unknown as WorldPost);

let feed: WorldPost[] = [];
const ctx: EngineCtx = {
  api: api as unknown as ApiClient, tuning, dataDir: '', trace, store,
  pools: () => ({} as LoadedPools), contentSource: { render: async () => null } as unknown as ContentSource,
  view: { recentPosts: (_n: number) => feed } as unknown as WorldView,
  runtime, entityMap, rivals: DEFAULT_FACTION_RIVALS,
  statusQueue: null, rpRounds: null,
  simNow: SIM0, tickNumber: 1, log: () => {},
};

async function run(): Promise<void> {
  console.log('A. doRepost');
  const pb = mkPost('p1', rb.profile.userId, '原神', '雷神这段演出真的封神');
  const fansBefore = rb.flags.syntheticFollowers;
  const done = await doRepost(ra, pb, ctx);
  ok(done && api.repostCalls.some((c) => c.token === 'tok:9101' && c.postId === 'p1'), 'A1 转发写真站');
  ok(ra.flags.reposted.has('p1'), 'A2 转发记账');
  const edge = ra.relationships.get(rb.profile.userId);
  ok(!!edge && edge.affinity > 0 && edge.salience > 0, 'A3 转发人对作者记一笔关系冲量');
  ok(rb.flags.syntheticFollowers > fansBefore, 'A4 被转发者涨粉（比被赞多）');
  ok(rb.recentEvents.some((e) => e.kind === 'repost_received'), 'A5 被转发者收到近身事件');
  ok((await doRepost(ra, pb, ctx)) === false && api.repostCalls.length === 1, 'A6 幂等：同帖不重复转');
  ok((await doRepost(rb, pb, ctx)) === false, 'A7 不转自己的帖');

  console.log('B. tryCascadeRepost 守门');
  const rival = mkPost('p2', '7001', '鸣潮'); // ra 阵营原神，鸣潮是对家
  ok((await tryCascadeRepost(ra, rival, ctx)) === false, 'B1 对家场景的帖不转（反应位还给回复路径）');
  applyInteraction(ra, '7002', 'replied', SIM0, tuning, 'hostile'); // 好感打负
  const grudge = mkPost('p3', '7002', '原神');
  ok((await tryCascadeRepost(ra, grudge, ctx)) === false, 'B2 对作者好感为负不转');
  const fine = mkPost('p4', '7003', '原神');
  ok((await tryCascadeRepost(ra, fine, ctx)) === true && api.repostCalls.some((c) => c.postId === 'p4'), 'B3 正常场景正常关系：转');

  console.log('C. 浏览顺手转');
  const hot = mkPost('p5', '7004', '原神', '这个二创必须让更多人看到');
  const rivalFeed = mkPost('p6', '7005', '鸣潮', '对家的爆点');
  feed = [hot, rivalFeed];
  await browseAndReact(rb, ctx, () => 0.001); // rng 极小：赞与转发判定必过（对家帖被守门挡）
  ok(api.repostCalls.some((c) => c.token === 'tok:9102' && c.postId === 'p5'), 'C1 对胃口的帖顺手转出去');
  ok(!api.repostCalls.some((c) => c.postId === 'p6'), 'C2 对家的帖再热也不转');

  console.log('D. RP 回合工具面');
  const defs = roundToolDefs();
  const rp = defs.find((d) => d.name === 'repost_post');
  ok(!!rp, 'D1 repost_post 在回合工具面');
  ok(!!rp && rp.description.includes('submit_quote'), 'D2 工具说明写清与引用的分工');
  ok(ROUND_MECHANICS.includes('repost_post'), 'D3 玩法块提及 repost_post');

  store.close();
  trace.close();
  rmSync(worldDir, { recursive: true, force: true });
  console.log(`\nsmoke:repost ${failed === 0 ? 'ALL GREEN' : 'FAILED'} — ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => { console.error(err); process.exit(1); });
