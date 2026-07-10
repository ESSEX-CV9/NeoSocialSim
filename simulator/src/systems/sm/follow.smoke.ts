import path from 'node:path';
import { rmSync, mkdirSync, writeFileSync } from 'node:fs';
import type { NpcProfile } from '@socialsim/shared';
import type { ContentSource } from '../../content-source/types.js';
import type { LoadedPools } from '@socialsim/shared';
import { loadConfig } from '../../config.js';
import { TuningService } from '../../tuning/tuning-service.js';
import { EntityRegistry } from '../../ecs/entity-registry.js';
import { NpcStateStore } from '../../state/npc-state-store.js';
import { TraceSink } from '../../trace/trace-sink.js';
import type { ApiClient } from '../../api-client.js';
import type { Entity } from '../../ecs/types.js';
import type { EngineCtx } from './engine-ctx.js';
import type { WorldView } from './world-view.js';
import { WorldRuntime } from './world-runtime.js';
import { DEFAULT_FACTION_RIVALS } from './faction-rivals.js';
import { applyInteraction, decaySalience } from './relationship.js';
import { loadFollowingState, syncDeclaredFollows, doFollow, maybeFollowAfterInteraction, maybeFollowBack } from './follow.js';
import { roundToolDefs, ROUND_MECHANICS } from '../rp-round.js';

/**
 * 关注行为冒烟（纯本地，fixture 现写现清，零网络）：
 *  A 声明实体化（档案 follows + 锚点声明 → admin 批量对、本地标记、查无此人跳过、重跑幂等语义）；
 *  B 关注集加载（翻页 / 失败容错）；
 *  C 处出感情与回关（双阈值 / 熟悉度衰减后不触发 / 已关注幂等 / 近身事件 / 好感为负不回关 / 每日上限与跨日恢复）；
 *  D RP 回合工具面（follow_user 注册与玩法块提及）；
 *  E 站外来人回关（送信员路径的判定函数）。
 * 跑：npm run smoke:follow -w @socialsim/simulator
 */

let passed = 0, failed = 0;
function ok(cond: boolean, msg: string): void {
  if (cond) { passed++; console.log(`  PASS ${msg}`); }
  else { failed++; console.error(`  FAIL ${msg}`); }
}

const cfg = loadConfig();
const dataDir = cfg.dataDir;
const WORLD = 'follow-smoke';
const worldDir = path.join(dataDir, 'worlds', WORLD);
rmSync(worldDir, { recursive: true, force: true });
mkdirSync(worldDir, { recursive: true });

// —— fixture：4 个 pure_sim（aa 声明关注 bb/realguy/ghost）+ 1 个锚点声明（newsdesk 关注 aa）——
const profiles: NpcProfile[] = [
  { userId: 9001, handle: 'aa', drivingMode: 'pure_sim', degradePolicy: 'degrade', alignment: { lawfulness: 0, morality: 0 }, interests: [], factions: [], chronotype: 'balanced', follows: ['bb', 'realguy', 'ghost'] },
  { userId: 9002, handle: 'bb', drivingMode: 'pure_sim', degradePolicy: 'degrade', alignment: { lawfulness: 0, morality: 0 }, interests: [], factions: [], chronotype: 'balanced' },
  { userId: 9003, handle: 'cc', drivingMode: 'pure_sim', degradePolicy: 'degrade', alignment: { lawfulness: 0, morality: 0 }, interests: [], factions: [], chronotype: 'balanced' },
  { userId: 9004, handle: 'dd', drivingMode: 'pure_sim', degradePolicy: 'degrade', alignment: { lawfulness: 0, morality: 0 }, interests: [], factions: [], chronotype: 'balanced' },
];
writeFileSync(path.join(worldDir, 'npc-profiles.json'), JSON.stringify({ profiles }), 'utf-8');
writeFileSync(path.join(worldDir, 'ambient-anchors.json'), JSON.stringify({
  anchors: [{ handle: 'newsdesk', displayName: '前线快报', sketch: '本地资讯号', follows: ['aa', 'ghost'] }],
}), 'utf-8');
// 回关必发生（掷骰=1 必过）、每日上限 2：便于确定性断言
writeFileSync(path.join(worldDir, 'tuning.json'), JSON.stringify({ follow: { followBackProb: 1, maxPerSimDay: 2 } }), 'utf-8');

/** 假社交站：只实现关注面用到的子集。 */
class FakeApi {
  bulkPairs: Array<{ followerId: string; followeeId: string }> = [];
  followCalls: Array<{ token: string; handle: string }> = [];
  followingPages = new Map<string, Array<{ items: Array<{ id: string }>; nextCursor: string | null }>>();
  failFollowing = false;
  adminBulkFollow(_t: string, pairs: Array<{ followerId: string; followeeId: string }>): Promise<void> {
    this.bulkPairs.push(...pairs);
    return Promise.resolve();
  }
  follow(token: string, handle: string): Promise<void> {
    this.followCalls.push({ token, handle });
    return Promise.resolve();
  }
  getFollowing(handle: string, _limit: number, cursor?: string): Promise<{ items: Array<{ id: string }>; nextCursor: string | null }> {
    if (this.failFollowing) return Promise.reject(new Error('boom'));
    const pages = this.followingPages.get(handle) ?? [{ items: [], nextCursor: null }];
    const idx = cursor ? Number(cursor) : 0;
    return Promise.resolve(pages[idx] ?? { items: [], nextCursor: null });
  }
  getUserByHandle(handle: string): Promise<{ user?: { id: number } }> {
    if (handle === 'realguy') return Promise.resolve({ user: { id: 7777 } });
    return Promise.reject(new Error('404'));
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
const entities = registry.getAll();
const [ea, eb, ec, ed] = entities as [Entity, Entity, Entity, Entity];
const entityMap = new Map<string, Entity>(entities.map((e) => [e.id, e]));

const SIM0 = 1_700_000_000_000;
const DAY = 86_400_000;
const api = new FakeApi();
const runtime = new WorldRuntime();
const ctxAt = (simNow: number, tick = 1): EngineCtx => ({
  api: api as unknown as ApiClient, tuning, dataDir: '', trace, store,
  pools: () => ({} as LoadedPools), contentSource: { render: async () => null } as unknown as ContentSource,
  view: {} as WorldView, runtime, entityMap, rivals: DEFAULT_FACTION_RIVALS,
  statusQueue: null, rpRounds: null,
  simNow, tickNumber: tick, log: () => {},
});

async function run(): Promise<void> {
  console.log('A. 声明实体化');
  const n1 = await syncDeclaredFollows({
    api: api as unknown as ApiClient, adminToken: 'k', dataDir, worldId: WORLD, entities,
    ambient: [{ userId: '9100', handle: 'newsdesk' }],
  });
  ok(n1 === 3, `A1 提交 3 对（aa→bb / aa→realguy / newsdesk→aa；ghost×2 查无此人跳过），实得 ${n1}`);
  ok(api.bulkPairs.some((p) => p.followerId === '9001' && p.followeeId === '9002'), 'A2 档案声明 aa→bb 成对');
  ok(api.bulkPairs.some((p) => p.followerId === '9001' && p.followeeId === '7777'), 'A3 站外账号经公开 API 解析（realguy→7777）');
  ok(api.bulkPairs.some((p) => p.followerId === '9100' && p.followeeId === '9001'), 'A4 锚点声明 newsdesk→aa 成对');
  ok(ea.flags.following.has('9002') && ea.flags.following.has('7777'), 'A5 声明的边同步进本地标记（防运行时重复关注）');
  const n2 = await syncDeclaredFollows({
    api: api as unknown as ApiClient, adminToken: 'k', dataDir, worldId: WORLD, entities,
    ambient: [{ userId: '9100', handle: 'newsdesk' }],
  });
  ok(n2 === 3, 'A6 重跑提交同一批（只补不删：幂等由服务端 insert-or-ignore 兜，客户端不需状态）');

  console.log('B. 关注集加载');
  api.followingPages.set('bb', [
    { items: Array.from({ length: 50 }, (_, i) => ({ id: String(100 + i) })), nextCursor: '1' },
    { items: [{ id: '999' }], nextCursor: null },
  ]);
  await loadFollowingState(eb, api as unknown as ApiClient, 10);
  ok(eb.flags.following.size === 51 && eb.flags.following.has('999'), `B1 翻页加载 51 条（实得 ${eb.flags.following.size}）`);
  api.failFollowing = true;
  await loadFollowingState(ec, api as unknown as ApiClient, 10);
  ok(ec.flags.following.size === 0, 'B2 加载失败容错为空集（防重兜底靠服务端幂等）');
  api.failFollowing = false;

  console.log('C. 处出感情与回关');
  const ctx = ctxAt(SIM0);
  const ccPost = { authorId: ec.profile.userId, authorHandle: 'cc', authorName: 'cc' };
  await maybeFollowAfterInteraction(ea, ccPost, ctx);
  ok(!ea.flags.following.has(ec.profile.userId), 'C1 没有交情不关注');
  for (let i = 0; i < 15; i++) applyInteraction(ea, ec.profile.userId, 'replied', SIM0, tuning, 'friendly');
  decaySalience(ea, 20, tuning); // 熟悉度衰减到阈值下（好感不衰减）
  await maybeFollowAfterInteraction(ea, ccPost, ctx);
  ok(!ea.flags.following.has(ec.profile.userId), 'C2 好感够但熟悉度不够：不关注');
  applyInteraction(ea, ec.profile.userId, 'replied', SIM0, tuning, 'friendly'); // 熟悉度拉回阈值上
  const callsBefore = api.followCalls.length;
  await maybeFollowAfterInteraction(ea, ccPost, ctx);
  ok(ea.flags.following.has(ec.profile.userId), 'C3 好感+熟悉度双阈值过：处出感情即关注');
  ok(api.followCalls.some((c) => c.token === 'tok:9001' && c.handle === 'cc'), 'C4 走真站 follow（按 handle）');
  ok(ec.recentEvents.some((e) => e.kind === 'follow_received'), 'C5 被关注者收到近身事件');
  ok(ec.flags.following.has(ea.profile.userId) && api.followCalls.some((c) => c.token === 'tok:9003' && c.handle === 'aa'), 'C6 回关（概率=1 必回）');
  await maybeFollowAfterInteraction(ea, ccPost, ctx);
  ok(api.followCalls.length === callsBefore + 2, 'C7 已关注幂等：不重复调真站');
  // 好感为负不回关：dd 被 aa 关注前先记一笔敌意
  applyInteraction(ed, ea.profile.userId, 'replied', SIM0, tuning, 'hostile');
  await doFollow(ea, { id: ed.profile.userId, handle: 'dd' }, ctx, '测试');
  ok(!ed.flags.following.has(ea.profile.userId), 'C8 对来人好感为负：不回关');
  // 每日上限（2）：aa 今天已关 cc、dd → 第三个被拦；跨模拟日恢复
  const okThird = await doFollow(ea, { id: '7000', handle: 'ee' }, ctx, '测试');
  ok(okThird === false && !ea.flags.following.has('7000'), 'C9 每日上限拦住第三次主动关注');
  const okNextDay = await doFollow(ea, { id: '7000', handle: 'ee' }, ctxAt(SIM0 + DAY), '测试');
  ok(okNextDay === true, 'C10 跨模拟日恢复');

  console.log('D. RP 回合工具面');
  const defs = roundToolDefs();
  ok(defs.some((d) => d.name === 'follow_user'), 'D1 follow_user 在回合工具面');
  ok(ROUND_MECHANICS.includes('follow_user'), 'D2 玩法块提及 follow_user');

  console.log('E. 站外来人回关');
  const callsBeforeE = api.followCalls.length;
  await maybeFollowBack(eb, { id: '8888', handle: 'human_fan' }, ctxAt(SIM0 + DAY));
  ok(eb.flags.following.has('8888') && api.followCalls.length === callsBeforeE + 1, 'E1 真人关注底噪号：按概率回关（走真站）');
  await maybeFollowBack(eb, { id: '8888', handle: 'human_fan' }, ctxAt(SIM0 + DAY));
  ok(api.followCalls.length === callsBeforeE + 1, 'E2 已回关幂等');

  store.close();
  trace.close();
  rmSync(worldDir, { recursive: true, force: true });
  console.log(`\nsmoke:follow ${failed === 0 ? 'ALL GREEN' : 'FAILED'} — ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => { console.error(err); process.exit(1); });
