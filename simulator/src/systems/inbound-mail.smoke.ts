import path from 'node:path';
import { rmSync, mkdirSync } from 'node:fs';
import type { LoadedPools, NpcProfile, StatusEvent } from '@socialsim/shared';
import { loadConfig } from '../config.js';
import { TuningService } from '../tuning/tuning-service.js';
import { EntityRegistry } from '../ecs/entity-registry.js';
import type { ApiClient } from '../api-client.js';
import { NpcStateStore } from '../state/npc-state-store.js';
import { TraceSink } from '../trace/trace-sink.js';
import { WorldView, type WorldPost } from './sm/world-view.js';
import { WorldRuntime } from './sm/world-runtime.js';
import { DEFAULT_FACTION_RIVALS } from './sm/faction-rivals.js';
import type { EngineCtx } from './sm/engine-ctx.js';
import type { RpRoundRunner } from './rp-round.js';
import type { StatusWritebackQueue } from './status-writeback-queue.js';
import type { Entity } from '../ecs/types.js';
import { scanInboundMail } from './inbound-mail.js';

/**
 * 送信员冒烟（纯本地，mock 通知流）：
 *  首扫只立水位不重放历史（有历史立最大 id / 无历史立 0）；水位线推进与幂等；
 *  分流去重（发起者是被驱动账号的通知跳过）；类型映射全六种（reply/quote/mention 可唤起、
 *  like 只进流水不进 Status 批、repost/follow 进流水+批）；积压多条只为最新一条唤起；
 *  事件描述带帖子全文（经 postById 取，不用 100 字截断的 excerpt）；翻页到水位线为止。
 * 跑：npm run smoke:inbound -w @socialsim/simulator
 */

let passed = 0, failed = 0;
function ok(cond: boolean, msg: string): void {
  if (cond) { passed++; console.log(`  PASS ${msg}`); }
  else { failed++; console.error(`  FAIL ${msg}`); }
}

interface FakeNotif {
  id: number;
  type: string;
  actor: { id: number; handle: string };
  postId: number | null;
  postExcerpt: string | null;
}

/** mock：getNotifications 按脚本分页吐；getPost 供 view.postById 取全文。 */
class FakeApi {
  pages: FakeNotif[][] = [];
  postTexts = new Map<string, string>();
  notifCalls = 0;
  getNotifications(_t: string, _limit: number, cursor?: string): Promise<{ items: FakeNotif[]; nextCursor: string | null }> {
    this.notifCalls++;
    const idx = cursor ? Number(cursor) : 0;
    const items = this.pages[idx] ?? [];
    const next = idx + 1 < this.pages.length ? String(idx + 1) : null;
    return Promise.resolve({ items, nextCursor: next });
  }
  getPost(id: string): Promise<unknown> {
    const content = this.postTexts.get(id);
    if (content === undefined) return Promise.reject(new Error('404'));
    return Promise.resolve({ post: { id: Number(id), author: { id: 2, handle: 'fan' }, content, createdAt: 1, likeCount: 0, replyCount: 0, viewCount: 0 } });
  }
}

const cfg = loadConfig();
const dataDir = cfg.dataDir;
const WORLD = 'inbound-smoke';
const worldDir = path.join(dataDir, 'worlds', WORLD);
rmSync(worldDir, { recursive: true, force: true });
mkdirSync(worldDir, { recursive: true });

const NOW = Date.parse('2026-07-03T21:00:00');

async function run(): Promise<void> {
  const tuning = new TuningService(dataDir);
  tuning.load(WORLD);
  const store = new NpcStateStore(dataDir, tuning);
  store.setWorld(WORLD);
  const trace = new TraceSink(dataDir);
  trace.setWorld(WORLD);
  const api = new FakeApi();

  const profile: NpcProfile = {
    userId: 9401, handle: 'aeri_in', drivingMode: 'pure_llm', degradePolicy: 'silent',
    alignment: { lawfulness: 0, morality: 0 }, interests: [], factions: [],
    chronotype: 'night', postingArchetype: 'kol',
  };
  const reg = new EntityRegistry();
  const e = reg.register({ userId: '9401', displayName: 'Aeri', profile }, tuning);
  e.auth = { token: 'tok', expiresAt: Date.now() + 3600_000 };
  // 一个被驱动的同伴账号（发起者是它的通知须被跳过）
  const driven = reg.register({ userId: '9402', displayName: 'NPC', profile: { ...profile, userId: 9402, handle: 'npc_b' } }, tuning);
  const entityMap = new Map<string, Entity>([['9401', e], ['9402', driven]]);

  const wakes: Array<{ ev: StatusEvent; parent: WorldPost }> = [];
  const fakeRounds = { maybeRunReact: (_e: Entity, ev: StatusEvent, parent: WorldPost) => { wakes.push({ ev, parent }); } } as unknown as RpRoundRunner;
  const dummyQueue = {} as StatusWritebackQueue;
  const ctx: EngineCtx = {
    api: api as unknown as ApiClient, tuning, dataDir: '', trace, store, pools: () => ({} as LoadedPools),
    contentSource: { render: () => Promise.resolve(null) }, view: new WorldView(api as unknown as ApiClient, store),
    runtime: new WorldRuntime(), entityMap, rivals: DEFAULT_FACTION_RIVALS,
    statusQueue: dummyQueue, rpRounds: fakeRounds, simNow: NOW, tickNumber: 1, log: () => {},
  };

  // ---- 首扫（有历史）：只立水位不重放 ----
  api.pages = [[{ id: 5, type: 'reply', actor: { id: 2, handle: 'fan' }, postId: 90, postExcerpt: '旧回复' }]];
  await scanInboundMail(e, ctx);
  ok(e.flags.lastSeenNotificationId === 5, '首扫立水位到当前最大 id');
  ok(e.recentEvents.length === 0 && wakes.length === 0, '首扫不重放历史（不进流水不唤起）');

  // ---- 新通知：真人 reply + 真人 like + 被驱动账号 reply ----
  api.postTexts.set('100', '姐，你之前那把薙刀后来做完了吗？想看实物');
  api.postTexts.set('99', '（她自己被赞的帖）');
  api.pages = [[
    { id: 8, type: 'reply', actor: { id: 9402, handle: 'npc_b' }, postId: 101, postExcerpt: '引擎内回复' },
    { id: 7, type: 'like', actor: { id: 2, handle: 'fan' }, postId: 99, postExcerpt: null },
    { id: 6, type: 'reply', actor: { id: 2, handle: 'fan' }, postId: 100, postExcerpt: '姐，你之前那把薙刀后来做完了吗？想看实...' },
  ]];
  await scanInboundMail(e, ctx);
  ok(e.flags.lastSeenNotificationId === 8, '水位线推进到最大 id（含被跳过的条目）');
  ok(e.recentEvents.filter((x) => x.kind === 'reply_received').length === 1, '被驱动账号的通知被分流跳过（引擎路径已送达）');
  const replyEv = e.recentEvents.find((x) => x.kind === 'reply_received');
  ok(replyEv?.description.includes('想看实物') === true, '事件描述带帖子全文（不用 100 字截断的 excerpt）');
  ok(replyEv?.fromHandle === 'fan' && replyEv?.fromUserId === '2', '事件带来人（Status 查好感用）');
  ok(replyEv?.postId === '100', '事件带 postId（提示词渲染 [post N]，回合工具凭它指认对象）');
  const likeEv = e.recentEvents.find((x) => x.kind === 'like_received');
  ok(!!likeEv && !e.flags.pendingStatusEvents.some((x) => x.kind === 'like_received'), '点赞只进流水不进 Status 批');
  ok(e.flags.pendingStatusEvents.some((x) => x.kind === 'reply_received'), '回复进 Status 批');
  ok(wakes.length === 1 && wakes[0]!.parent.id === '100' && wakes[0]!.parent.text.includes('薙刀'), '真人回复唤起一次 RP 回合，parent 是那条回帖全文');

  // ---- 幂等：同页重扫无新条目 ----
  await scanInboundMail(e, ctx);
  ok(e.recentEvents.length === 2 && wakes.length === 1, '重扫同页幂等（水位线挡住）');

  // ---- 六类映射 + 积压只唤起最新一条 ----
  api.postTexts.set('102', '@aeri_in 这薙刀图是真的绝');
  api.postTexts.set('103', '（被转发的帖）');
  api.postTexts.set('104', '也问一句薙刀卖不卖');
  api.pages = [[
    { id: 12, type: 'reply', actor: { id: 3, handle: 'fan2' }, postId: 104, postExcerpt: null },
    { id: 11, type: 'mention', actor: { id: 2, handle: 'fan' }, postId: 102, postExcerpt: null },
    { id: 10, type: 'follow', actor: { id: 3, handle: 'fan2' }, postId: null, postExcerpt: null },
    { id: 9, type: 'repost', actor: { id: 2, handle: 'fan' }, postId: 103, postExcerpt: null },
  ]];
  await scanInboundMail(e, ctx);
  ok(e.recentEvents.some((x) => x.kind === 'mention_received') && e.recentEvents.some((x) => x.kind === 'follow_received') && e.recentEvents.some((x) => x.kind === 'repost_received'), 'mention/follow/repost 三类新种类都进流水');
  ok(e.flags.pendingStatusEvents.some((x) => x.kind === 'follow_received'), 'follow 进 Status 批');
  ok(wakes.length === 2 && wakes[1]!.parent.id === '104', '积压多条可唤起事件只为最新一条唤起回合');

  // ---- 翻页到水位线为止 ----
  api.notifCalls = 0;
  api.postTexts.set('105', '第二页的回复');
  api.pages = [
    [{ id: 14, type: 'like', actor: { id: 2, handle: 'fan' }, postId: 99, postExcerpt: null }],
    [{ id: 13, type: 'reply', actor: { id: 2, handle: 'fan' }, postId: 105, postExcerpt: null }, { id: 12, type: 'reply', actor: { id: 3, handle: 'fan2' }, postId: 104, postExcerpt: null }],
    [{ id: 5, type: 'reply', actor: { id: 2, handle: 'fan' }, postId: 90, postExcerpt: null }],
  ];
  await scanInboundMail(e, ctx);
  ok(api.notifCalls === 2 && e.flags.lastSeenNotificationId === 14, '跨页收新条目、到水位线即停（不翻第三页）');
  ok(e.recentEvents.filter((x) => x.description.includes('第二页的回复')).length === 1, '第二页的新回复被送达');

  // ---- 首扫（无历史）：立水位 0，之后第一条照常送达 ----
  const e2 = reg.register({ userId: '9403', displayName: 'E2', profile: { ...profile, userId: 9403, handle: 'aeri_in2' } }, tuning);
  e2.auth = { token: 'tok2', expiresAt: Date.now() + 3600_000 };
  entityMap.set('9403', e2);
  api.pages = [];
  await scanInboundMail(e2, ctx);
  ok(e2.flags.lastSeenNotificationId === 0, '无历史首扫立水位 0');
  api.postTexts.set('106', '史上第一条回复');
  api.pages = [[{ id: 1, type: 'reply', actor: { id: 2, handle: 'fan' }, postId: 106, postExcerpt: null }]];
  await scanInboundMail(e2, ctx);
  ok(e2.recentEvents.some((x) => x.description.includes('史上第一条回复')), '立水位后的第一条通知照常送达（不被当历史吞掉）');

  // ---- 扫描范围（L5-4 §5.2 真人升档）：pure_sim 也扫（只为升档、不记近身事件/不唤起）；half_llm 等不扫 ----
  const e3 = reg.register({ userId: '9404', displayName: 'E3', profile: { ...profile, userId: 9404, handle: 'plain_in', drivingMode: 'pure_sim' } }, tuning);
  e3.auth = { token: 'tok3', expiresAt: Date.now() + 3600_000 };
  api.notifCalls = 0;
  api.pages = [];
  await scanInboundMail(e3, ctx);
  ok(api.notifCalls > 0, 'pure_sim 账号会被扫（为真人升档，L5-4 §5.2）');
  ok(e3.recentEvents.length === 0, 'pure_sim 扫描只为升档、不记近身事件/不唤起回合');
  const e4 = reg.register({ userId: '9405', displayName: 'E4', profile: { ...profile, userId: 9405, handle: 'half_in', drivingMode: 'half_llm' } }, tuning);
  e4.auth = { token: 'tok4', expiresAt: Date.now() + 3600_000 };
  api.notifCalls = 0;
  await scanInboundMail(e4, ctx);
  ok(api.notifCalls === 0, 'half_llm 等其余模式不扫通知（升档只覆盖底噪 pure_sim 与主角 pure_llm）');

  store.close();
  trace.close();
}

run()
  .catch((err) => { console.error(err); failed++; })
  .finally(() => {
    rmSync(worldDir, { recursive: true, force: true });
    console.log(`\n${failed === 0 ? 'OK' : 'FAILED'} — ${passed} passed, ${failed} failed`);
    process.exit(failed === 0 ? 0 : 1);
  });
