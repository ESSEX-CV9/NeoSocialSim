import path from 'node:path';
import { rmSync, mkdirSync, writeFileSync } from 'node:fs';
import Database from 'better-sqlite3';
import type { LoadedPools, NpcProfile } from '@socialsim/shared';
import { loadConfig } from '../config.js';
import { TuningService } from '../tuning/tuning-service.js';
import { EntityRegistry } from '../ecs/entity-registry.js';
import { LLMScheduler } from '../llm/scheduler.js';
import type { LlmResolver } from '../llm/registry.js';
import type { ApiClient } from '../api-client.js';
import type { LLMProvider, LLMResponse, ContentBlock } from '../llm/types.js';
import { NpcStateStore } from '../state/npc-state-store.js';
import { TraceSink } from '../trace/trace-sink.js';
import { WorldView } from './sm/world-view.js';
import { WorldRuntime } from './sm/world-runtime.js';
import { DEFAULT_FACTION_RIVALS } from './sm/faction-rivals.js';
import type { EngineCtx } from './sm/engine-ctx.js';
import type { ContentSource } from '../content-source/types.js';
import { RpRoundRunner } from './rp-round.js';
import { StateMachineSystem } from './state-machine-system.js';
import type { Entity } from '../ecs/types.js';

/**
 * 自主调度冒烟（纯本地，scripted FakeProvider）：
 *  RP 回合——意向触发 submit_post 真落地（createPost + 意向标 done + 近身事件 + 审计）；
 *  事件唤起——decline 合法（不发帖但有审计）、add_intent 插计划、内容盲频率闸；
 *  意向闹钟——StateMachineSystem 到点唤起、过期计划直接放弃；
 *  纯 LLM 退出确定性——Composing/浏览互动不再走内容路由（对照组 pure_sim 照走）。
 * 跑：npm run smoke:round -w @socialsim/simulator
 */

let passed = 0, failed = 0;
function ok(cond: boolean, msg: string): void {
  if (cond) { passed++; console.log(`  PASS ${msg}`); }
  else { failed++; console.error(`  FAIL ${msg}`); }
}
const usage = { inputTokens: 1, outputTokens: 1 };

/** 脚本化回合：按预置剧本逐次吐工具调用（tool_use 批）→ 收尾文本。捕获最近一次请求供断言。 */
class ScriptedProvider implements LLMProvider {
  calls = 0;
  script: ContentBlock[][] = [];
  lastSystem = '';
  lastUser = '';
  chat(params: { system: string; messages: Array<{ content: unknown }> }): Promise<LLMResponse> {
    this.lastSystem = params.system;
    const first = params.messages[0]?.content;
    this.lastUser = typeof first === 'string' ? first : JSON.stringify(first ?? '');
    const blocks = this.script[this.calls] ?? [{ type: 'text', text: '（收尾）' } as ContentBlock];
    this.calls++;
    const hasTool = blocks.some((b) => b.type === 'tool_use');
    return Promise.resolve({ content: blocks, stopReason: hasTool ? 'tool_use' : 'end_turn', usage });
  }
}

class FakeApi {
  posts: Array<{ text: string; replyToId?: string; quoteOfId?: string }> = [];
  /** getPost 可解析的世界帖（submit_reply/submit_quote 校验对象用）。 */
  worldPosts = new Map<string, { id: string; authorId: number; authorHandle: string; content: string; replyToId?: string }>();
  /** 可配时间线（feed 块测试用）：home=关注流（TimelineItem 形态）、global=全局流。 */
  timeline: { home: unknown[]; global: unknown[] } = { home: [], global: [] };
  getTimeline(_token?: string, _limit?: number, feed: 'home' | 'global' = 'global'): Promise<{ items: unknown[]; nextCursor: null }> {
    return Promise.resolve({ items: this.timeline[feed], nextCursor: null });
  }
  getUserPosts(): Promise<{ items: unknown[]; nextCursor: null }> { return Promise.resolve({ items: [], nextCursor: null }); }
  getNotifications(): Promise<{ items: unknown[]; nextCursor: null }> { return Promise.resolve({ items: [], nextCursor: null }); }
  getPost(id: string): Promise<unknown> {
    const p = this.worldPosts.get(id);
    if (!p) return Promise.reject(new Error('404'));
    return Promise.resolve({ post: { id: p.id, author: { id: p.authorId, handle: p.authorHandle }, content: p.content, createdAt: 1, ...(p.replyToId ? { replyToId: p.replyToId } : {}), likeCount: 0, replyCount: 0, viewCount: 0 } });
  }
  createPost(_t: string, text: string, replyToId?: string, quoteOfId?: string): Promise<{ id: string }> {
    this.posts.push({ text, ...(replyToId !== undefined ? { replyToId } : {}), ...(quoteOfId !== undefined ? { quoteOfId } : {}) });
    return Promise.resolve({ id: `p${this.posts.length}` });
  }
  scheduled: Array<{ content: string; scheduledAt: number }> = [];
  createScheduledPost(_t: string, input: { content: string; scheduledAt: number }): Promise<{ id: number }> {
    this.scheduled.push({ content: input.content, scheduledAt: input.scheduledAt });
    return Promise.resolve({ id: this.scheduled.length });
  }
  likePost(): Promise<void> { return Promise.resolve(); }
}

const cfg = loadConfig();
const dataDir = cfg.dataDir;
const WORLD = 'round-smoke';
const HANDLE = 'aeri_rd';
const UID = '9301';
const worldDir = path.join(dataDir, 'worlds', WORLD);
const npcDir = path.join(worldDir, 'npcs', HANDLE);
rmSync(worldDir, { recursive: true, force: true });
mkdirSync(npcDir, { recursive: true });

const NOW = Date.parse('2026-07-03T21:00:00');

async function run(): Promise<void> {
  writeFileSync(path.join(npcDir, 'character.yaml'), '人格特质:\n  - 顶流 coser\n', 'utf-8');

  const tuning = new TuningService(dataDir);
  tuning.load(WORLD);
  const store = new NpcStateStore(dataDir, tuning);
  store.setWorld(WORLD);
  const trace = new TraceSink(dataDir);
  trace.setWorld(WORLD);
  const api = new FakeApi();
  const scheduler = new LLMScheduler();
  const provider = new ScriptedProvider();
  // ca 环节给 null（回合无料跑，脚本更可控）；rp/life 用脚本 provider。
  const resolver: LlmResolver = { resolve: (role) => (role === 'ca' ? null : { provider, model: 'fake' }), media: () => ({ captionEnabled: false, directVision: false }) };

  const profile: NpcProfile = {
    userId: 9301, handle: HANDLE, drivingMode: 'pure_llm', degradePolicy: 'silent',
    alignment: { lawfulness: 0, morality: 0 }, interests: ['cos'], factions: ['coser'],
    chronotype: 'night', postingArchetype: 'kol',
  };
  const reg = new EntityRegistry();
  const e = reg.register({ userId: UID, displayName: 'Aeri', profile }, tuning);
  e.auth = { token: 'tok', expiresAt: Date.now() + 3600_000 };
  e.schedule.activeHours = new Array(24).fill(1);
  e.flags.lastLifeRunAt = NOW; // 不触发 stale 补推演，专测回合

  store.upsertLifeLine(UID, { id: 'naginata', title: '赶工薙刀', status: '打磨中', startedAt: NOW - 40 * 3_600_000, updatedAt: NOW - 3_600_000, visibility: 'public' });

  const entityMap = new Map<string, Entity>([[UID, e]]);
  const runtime = new WorldRuntime();
  const view = new WorldView(api as unknown as ApiClient, store);
  const rounds = new RpRoundRunner(resolver, scheduler, tuning, trace, store, api as unknown as ApiClient, dataDir, 'admintok');
  const spyCalls: string[] = [];
  const spySource: ContentSource = { render: (req2) => { spyCalls.push(req2.entity.profile.handle); return Promise.resolve(null); } };
  const ctx: EngineCtx = {
    api: api as unknown as ApiClient, tuning, dataDir: '', trace, store, pools: () => ({} as LoadedPools),
    contentSource: spySource, view, runtime, entityMap, rivals: DEFAULT_FACTION_RIVALS,
    statusQueue: null, rpRounds: rounds, simNow: NOW, tickNumber: 1, log: () => {},
  };

  // ---- 回合①：意向触发 → submit_post 真落地 ----
  const intent = { id: 'i1', dueAt: NOW, note: '发打磨完工的进度帖', lineId: 'naginata', status: 'pending' as const, createdAt: NOW - 3_600_000 };
  store.upsertIntent(UID, intent);
  provider.script = [[{ type: 'tool_use', id: 'r1', name: 'submit_post', input: { content: '薙刀打磨完工！明天上色，冲。' } }]];
  provider.calls = 0;
  const out1 = await rounds.runRound(e, ctx, { kind: 'intent', intent });
  ok(out1?.postId === 'p1' && api.posts[0]?.text.includes('打磨完工') === true, '意向回合 submit_post 真发出（createPost）');
  ok(api.posts[0]?.replyToId === undefined, '意向回合发的是顶层帖');
  ok(store.listIntents(UID, { status: 'all' }).find((i) => i.id === 'i1')?.status === 'done', '发成后意向标 done');
  ok(e.recentEvents.some((ev) => ev.kind === 'own_post_published' && ev.description.includes('打磨完工')), '发出进近身事件流水');
  ok(e.flags.lastPostAt === NOW, 'lastPostAt 已刷新');

  // ---- 回合①b：submit_post 带 delayMinutes → 定时发布（走 createScheduledPost，不即时发）----
  const intentS = { id: 'iS', dueAt: NOW, note: '晚点发个预告', status: 'pending' as const, createdAt: NOW - 3_600_000 };
  store.upsertIntent(UID, intentS);
  const postsBeforeS = api.posts.length;
  provider.script = [[{ type: 'tool_use', id: 'rs', name: 'submit_post', input: { content: '晚上八点见，正片预告。', delayMinutes: 120 } }]];
  provider.calls = 0;
  const outS = await rounds.runRound(e, ctx, { kind: 'intent', intent: intentS });
  ok(api.scheduled.length === 1 && api.scheduled[0]!.content.includes('正片预告'), 'delayMinutes → 走 createScheduledPost');
  ok(api.scheduled[0]!.scheduledAt === NOW + 120 * 60_000, '定时时刻 = 现在 + 延迟分钟');
  ok(api.posts.length === postsBeforeS, '定时发布不即时发帖（posts 不增）');
  ok(outS?.scheduledId !== undefined && outS?.postId === undefined, 'outcome 记 scheduledId、无 postId');
  ok(store.listIntents(UID, { status: 'all' }).find((i) => i.id === 'iS')?.status === 'done', '排定定时帖后意向也标 done');

  // ---- 回合②：事件唤起 → decline + add_intent（不发帖但有审计）----
  const parent = { id: 'x1', authorId: '8001', authorHandle: 'bob', authorName: 'Bob', text: '薙刀也就那样吧', shape: 'reply' as const, createdAt: NOW, rootId: 'x0', likeCount: 0, replyCount: 0, viewCount: 0 };
  provider.script = [[
    { type: 'tool_use', id: 'r2', name: 'decline', input: { reason: '懒得理阴阳怪气' } },
    { type: 'tool_use', id: 'r3', name: 'add_intent', input: { inHours: 3, note: '晚点发条正片图堵嘴' } },
  ]];
  provider.calls = 0;
  const out2 = await rounds.runRound(e, ctx, { kind: 'react', ev: { kind: 'reply_received', simTime: NOW, description: 'x', fromUserId: '8001', fromHandle: 'bob' }, parent });
  ok(out2?.declined?.includes('懒得理') === true && api.posts.length === 1, '事件回合 decline：不发帖是合法产出');
  ok(store.listIntents(UID).some((i) => i.note.includes('堵嘴')), 'add_intent 往自己的计划插了一条');

  // ---- 回合③：形态归她（三工具拆分）——意向回合也能挂串；事件回合也能发顶层/引用；坏 id 报错退回 ----
  api.worldPosts.set('x1', { id: 'x1', authorId: 8001, authorHandle: 'bob', content: '薙刀也就那样吧', replyToId: 'x0' });
  const intent3 = { id: 'i3', dueAt: NOW, note: '回一下那条阴阳怪气', status: 'pending' as const, createdAt: NOW };
  store.upsertIntent(UID, intent3);
  // 故意抄上下文标注全文「[post x1]」——工具边界须归一化（活世界实测 LLM 就这么填）
  provider.script = [[{ type: 'tool_use', id: 'r5', name: 'submit_reply', input: { content: '那样是哪样，说来听听？', replyToId: '[post x1]' } }]];
  provider.calls = 0;
  const out3 = await rounds.runRound(e, ctx, { kind: 'intent', intent: intent3 });
  const lastReply = api.posts[api.posts.length - 1]!;
  ok(out3?.postId !== undefined && lastReply.replyToId === 'x1' && lastReply.quoteOfId === undefined, '意向回合也能挂串（submit_reply，形态归她不归触发类型）；「[post x1]」被归一化为 x1');
  ok(e.recentEvents.some((ev) => ev.kind === 'own_reply_sent' && ev.description.includes('@bob') && ev.postId === out3?.postId), '挂串产出的事件按回复形态描述且带 postId');

  provider.script = [[{ type: 'tool_use', id: 'r6', name: 'submit_post', input: { content: '统一回复下：人没事，在赶工。' } }]];
  provider.calls = 0;
  const out4 = await rounds.runRound(e, ctx, { kind: 'react', ev: { kind: 'reply_received', simTime: NOW, description: 'x', fromUserId: '8001', fromHandle: 'bob' }, parent });
  ok(out4?.postId !== undefined && api.posts[api.posts.length - 1]!.replyToId === undefined, '事件回合也能选发顶层帖（引擎不再自动挂串）');

  provider.script = [[{ type: 'tool_use', id: 'r7', name: 'submit_quote', input: { content: '给大家看看什么叫云评价', quoteOfId: 'x1' } }]];
  provider.calls = 0;
  const out5 = await rounds.runRound(e, ctx, { kind: 'react', ev: { kind: 'reply_received', simTime: NOW, description: 'x', fromUserId: '8001', fromHandle: 'bob' }, parent });
  const lastQuote = api.posts[api.posts.length - 1]!;
  ok(out5?.postId !== undefined && lastQuote.quoteOfId === 'x1' && lastQuote.replyToId === undefined, '引用帖形态可用（submit_quote → createPost 带 quoteOfId）');
  ok(e.recentEvents.some((ev) => ev.kind === 'own_post_published' && ev.description.includes('引用了 @bob')), '引用产出的事件按引用形态描述');

  const postsBefore = api.posts.length;
  provider.script = [
    [{ type: 'tool_use', id: 'r8', name: 'submit_reply', input: { content: '回个不存在的', replyToId: 'no-such' } }],
    [{ type: 'tool_use', id: 'r9', name: 'decline', input: { reason: '找不到那条了' } }],
  ];
  provider.calls = 0;
  const out6 = await rounds.runRound(e, ctx, { kind: 'react', ev: { kind: 'reply_received', simTime: NOW, description: 'x', fromUserId: '8001', fromHandle: 'bob' }, parent });
  ok(api.posts.length === postsBefore && out6?.declined !== undefined, '坏 id 报错退回她重来（不静默错投），她转而 decline');

  // ---- 内容盲频率闸 ----
  e.flags.lastRpReactAt = NOW;
  const callsBefore = provider.calls;
  rounds.maybeRunReact(e, { kind: 'reply_received', simTime: NOW, description: 'y', fromUserId: '8001', fromHandle: 'bob' }, parent, ctx);
  await new Promise((r) => setTimeout(r, 50));
  ok(provider.calls === callsBefore, '事件唤起被频率闸拦下（内容盲，只看间隔）');

  // ---- 回合占线时被丢弃的唤起不消耗频率闸窗口 ----
  e.flags.lastRpReactAt = 0;
  e.flags.agentBusy = true;
  rounds.maybeRunReact(e, { kind: 'reply_received', simTime: NOW, description: 'z', fromUserId: '8001', fromHandle: 'bob' }, parent, ctx);
  ok(e.flags.lastRpReactAt === 0, '占线丢弃的唤起不盖频率闸时间戳（下一事件仍可唤起）');
  e.flags.agentBusy = false;

  // ---- 意向闹钟经 StateMachineSystem + 过期放弃 ----
  const system = new StateMachineSystem(
    api as unknown as ApiClient, tuning, trace, store, () => ({} as LoadedPools), entityMap, runtime,
    DEFAULT_FACTION_RIVALS, spySource, null, null, rounds,
  );
  store.upsertIntent(UID, { id: 'i-late', dueAt: NOW - 10 * 3_600_000, note: '太晚的旧计划', status: 'pending', createdAt: NOW - 20 * 3_600_000 });
  store.upsertIntent(UID, { id: 'i-due', dueAt: NOW + 60_000, note: '到点的计划', status: 'pending', createdAt: NOW });
  provider.script = [[{ type: 'tool_use', id: 'r4', name: 'submit_post', input: { content: '按计划来的帖。' } }]];
  provider.calls = 0;
  await system.update([e], { simTime: NOW + 120_000, tickNumber: 2, deltaMs: 1000 });
  await new Promise((r) => setTimeout(r, 100));
  ok(store.listIntents(UID, { status: 'all' }).find((i) => i.id === 'i-late')?.status === 'skipped', '过期计划直接放弃（不补发昨天的帖）');
  await system.update([e], { simTime: NOW + 180_000, tickNumber: 3, deltaMs: 1000 });
  await new Promise((r) => setTimeout(r, 100));
  ok(store.listIntents(UID, { status: 'all' }).find((i) => i.id === 'i-due')?.status === 'done' && api.posts.some((p) => p.text === '按计划来的帖。'), '意向闹钟：到点经系统唤起回合并发出');

  // ---- 纯 LLM 退出确定性触发（对照组 pure_sim 照走内容路由）----
  spyCalls.length = 0;
  e.activity = { state: 'Composing', enteredAt: NOW };
  await system.update([e], { simTime: NOW + 240_000, tickNumber: 4, deltaMs: 1000 });
  ok(spyCalls.length === 0 && e.activity.state === 'Browsing', '纯 LLM 不走确定性 Composing（未触内容路由，弹回 Browsing）');
  const simProfile: NpcProfile = { ...profile, userId: 9302, handle: 'plainx', drivingMode: 'pure_sim' };
  const e2 = reg.register({ userId: '9302', displayName: 'Plain', profile: simProfile }, tuning);
  e2.auth = { token: 'tok2', expiresAt: Date.now() + 3600_000 };
  e2.schedule.activeHours = new Array(24).fill(1);
  e2.activity = { state: 'Composing', enteredAt: NOW };
  entityMap.set('9302', e2);
  await system.update([e2], { simTime: NOW + 300_000, tickNumber: 5, deltaMs: 1000 });
  ok(spyCalls.includes('plainx'), '对照组：pure_sim 的 Composing 照走内容路由');

  // ---- feed 块 + 闲逛回合（m5-player-presence.md §1.1/§1.2）----
  api.timeline = {
    home: [
      { type: 'post', post: { id: 'hp1', author: { id: 7001, handle: 'realwu', displayName: '老吴' }, content: '今天团建好累', createdAt: NOW - 60_000, likeCount: 2, replyCount: 0 } },
      { type: 'repost', repostedBy: { handle: 'friendx', displayName: '朋友X' }, post: { id: 'hp2', author: { id: 7002, handle: 'other2', displayName: '甲' }, content: '被转的原帖', createdAt: NOW - 120_000, likeCount: 5, replyCount: 1 } },
      { type: 'post', post: { id: 'selfp', author: { id: 9301, handle: HANDLE }, content: '我自己的帖不该出现', createdAt: NOW, likeCount: 0, replyCount: 0 } },
    ],
    global: [
      { id: 'hp1', author: { id: 7001, handle: 'realwu' }, content: '今天团建好累', createdAt: NOW - 60_000, likeCount: 2, replyCount: 0 },
      { id: 'gp1', author: { id: 7003, handle: 'passerby' }, content: '全局补足帖', createdAt: NOW - 180_000, likeCount: 0, replyCount: 0 },
    ],
  };
  provider.script = [[{ type: 'tool_use', id: 'rb1', name: 'decline', input: { reason: '划过去了' } }]];
  provider.calls = 0;
  const outB = await rounds.runRound(e, ctx, { kind: 'browse' });
  ok(outB?.declined !== undefined, '闲逛回合跑通（decline 是常态产出）');
  {
    const sys = provider.lastSystem;
    ok(sys.includes('<feed>') && sys.includes('[post hp1]') && sys.includes('老吴 (@realwu)'), 'feed 块进提示词（<feed> 段 + [post N] + 昵称 (@handle)）');
    ok(sys.includes('朋友X (@friendx) 转发了'), '关注流的转发条目渲染「谁转发了」');
    ok(!sys.includes('我自己的帖不该出现'), '自己的帖不进 feed');
    ok(sys.includes('全局补足帖') && sys.indexOf('[post hp1]') < sys.indexOf('[post gp1]'), '全局流补足去重、关注流在前');
    ok(sys.includes('scrolling'), '闲逛任务块：没有义务、划过是常态（task 在 system 块流里）');
  }

  // 闲逛闹钟两道闸（maybeRunBrowse）：首见只排闹钟；到点才唤起；真实间隔闸拦住时不推闹钟（被拦不丢）。
  const rng05 = () => 0.5;
  e.flags.nextBrowseAtSim = 0;
  const callsB0 = provider.calls;
  rounds.maybeRunBrowse(e, ctx, rng05);
  ok(e.flags.nextBrowseAtSim > NOW && provider.calls === callsB0, '首见只排闹钟不开回合（开世界不齐射）');
  provider.script = [[{ type: 'tool_use', id: 'rb2', name: 'decline', input: { reason: '没啥想说的' } }]];
  provider.calls = 0;
  e.flags.nextBrowseAtSim = NOW - 1;
  rounds.maybeRunBrowse(e, ctx, rng05);
  await new Promise((r) => setTimeout(r, 100));
  ok(provider.calls > 0 && e.flags.nextBrowseAtSim > NOW, '到点唤起闲逛回合并排下一次');
  const alarmStuck = NOW - 1;
  e.flags.nextBrowseAtSim = alarmStuck;
  const callsB2 = provider.calls;
  rounds.maybeRunBrowse(e, ctx, rng05);
  ok(provider.calls === callsB2 && e.flags.nextBrowseAtSim === alarmStuck, '真实间隔闸拦住：不跑也不推闹钟（闸一过即补跑）');
  e.flags.nextBrowseAtSim = 0;
  api.timeline = { home: [], global: [] };

  // ---- 审计 ----
  trace.close();
  const db = new Database(path.join(worldDir, 'sim-trace.db'), { readonly: true });
  const rows = db.prepare("SELECT * FROM gm_agent_log WHERE kind = 'rp_round' ORDER BY id ASC").all() as Array<{ summary: string; detail: string }>;
  db.close();
  ok(rows.length >= 3, `每个回合都有审计（${rows.length} 行 rp_round）`);
  ok(rows.some((r) => r.summary.includes('不回应')), 'decline 也留了审计（她为什么不理）');
  ok(rows.some((r) => r.summary.startsWith('[browse]')), '闲逛回合审计带 trigger=browse');
  const d = JSON.parse(rows[0]!.detail) as { system: string; log: unknown[]; outcome: { postId?: string } };
  ok(d.system.includes('赶工薙刀') && d.outcome.postId === 'p1', '审计 detail 含完整提示词与结果（可回放，生活线在提示词里）');

  store.close();
}

run()
  .catch((err) => { console.error(err); failed++; })
  .finally(() => {
    rmSync(worldDir, { recursive: true, force: true });
    console.log(`\n${failed === 0 ? 'OK' : 'FAILED'} — ${passed} passed, ${failed} failed`);
    process.exit(failed === 0 ? 0 : 1);
  });
