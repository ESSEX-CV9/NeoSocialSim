import path from 'node:path';
import { rmSync, mkdirSync, writeFileSync } from 'node:fs';
import type { NpcProfile } from '@socialsim/shared';
import { loadConfig } from '../config.js';
import { TuningService } from '../tuning/tuning-service.js';
import { EntityRegistry } from '../ecs/entity-registry.js';
import { NpcStateStore } from '../state/npc-state-store.js';
import { TraceSink } from '../trace/trace-sink.js';
import type { ApiClient } from '../api-client.js';
import type { Entity, TickContext } from '../ecs/types.js';
import type { LlmResolver } from '../llm/registry.js';
import type { LLMScheduler } from '../llm/scheduler.js';
import type { LLMResponse } from '../llm/types.js';
import { WorldRuntime } from './sm/world-runtime.js';
import { applyInteraction } from './sm/relationship.js';
import { DmInbox } from './dm-inbox.js';
import { DmRoundRunner, dmToolDefs, DM_MECHANICS, type DmCtx } from './dm-round.js';
import { describeAgentPrompts } from '../prompt/agent-prompt-schema.js';

/**
 * 私信冒烟（纯本地，fixture 现写现清，scripted provider 零真网络）：
 *  A 收件调度（排程=攒批+延迟 / 新消息顺延合并 / 最新是自己不排 / 到点在线触发 /
 *    离线关系浅顺延到在线时段 / 离线好感深照回）；
 *  B 私聊回合（连发两条落真站 / 已读回执 / dm_received+own_dm_sent 进流水 / 关系累积 /
 *    已读不回 / 消息请求先收下 / 单轮连发封顶）；
 *  C 主动私聊（建会话 / 意向 done / 查无此人 skipped）；
 *  D schema 注册（dm_round 第九上下文）。
 * 跑：npm run smoke:dm -w @socialsim/simulator
 */

let passed = 0, failed = 0;
function ok(cond: boolean, msg: string): void {
  if (cond) { passed++; console.log(`  PASS ${msg}`); }
  else { failed++; console.error(`  FAIL ${msg}`); }
}

const cfg = loadConfig();
const dataDir = cfg.dataDir;
const WORLD = 'dm-smoke';
const worldDir = path.join(dataDir, 'worlds', WORLD);
rmSync(worldDir, { recursive: true, force: true });
mkdirSync(worldDir, { recursive: true });
// 攒批 3 分钟、延迟固定 10 分钟（min=max 便于断言）、离线线：好感 20
writeFileSync(path.join(worldDir, 'tuning.json'), JSON.stringify({
  dm: { scanIntervalRealMs: 0, batchWindowSimMin: 3, replyDelayMinSimMin: 10, replyDelayMaxSimMin: 10, maxMessagesPerRound: 3 },
}), 'utf-8');

const profiles: NpcProfile[] = [
  { userId: 9401, handle: 'day_girl', drivingMode: 'pure_llm', degradePolicy: 'silent', alignment: { lawfulness: 0, morality: 0 }, interests: [], factions: [], chronotype: 'balanced', activeHours: new Array(24).fill(1) },
  { userId: 9402, handle: 'night_owl', drivingMode: 'half_llm', degradePolicy: 'degrade', alignment: { lawfulness: 0, morality: 0 }, interests: [], factions: [], chronotype: 'balanced', activeHours: new Array(24).fill(0).map((_, h) => (h === 9 ? 1 : 0)) },
];
writeFileSync(path.join(worldDir, 'npc-profiles.json'), JSON.stringify({ profiles }), 'utf-8');

interface FakeConv { id: number; unreadCount: number; state: string; lastMessage: { id: number; senderId: number; createdAt: number } | null; otherParticipant: { id: number; handle: string; displayName?: string } }
class FakeApi {
  convsByToken = new Map<string, FakeConv[]>();
  messages = new Map<number, Array<{ id: number; sender: { id: number; handle: string; displayName?: string }; content: string; createdAt: number }>>();
  sent: Array<{ token: string; convId: number; content: string }> = [];
  readCalls: number[] = [];
  acceptCalls: number[] = [];
  createdConvs: number[] = [];
  listConversations(token: string, filter: string): Promise<{ items: FakeConv[]; nextCursor: null }> {
    const all = this.convsByToken.get(token) ?? [];
    return Promise.resolve({ items: all.filter((c) => (filter === 'requests' ? c.state === 'request' : c.state !== 'request' && c.unreadCount > 0)), nextCursor: null });
  }
  listMessages(_t: string, convId: number): Promise<{ items: unknown[]; nextCursor: null }> {
    return Promise.resolve({ items: [...(this.messages.get(Number(convId)) ?? [])].reverse(), nextCursor: null });
  }
  sendMessage(token: string, convId: number, content: string): Promise<{ message: { id: number } }> {
    this.sent.push({ token, convId: Number(convId), content });
    return Promise.resolve({ message: { id: 900 + this.sent.length } });
  }
  markConversationRead(_t: string, convId: number): Promise<void> {
    this.readCalls.push(Number(convId));
    return Promise.resolve();
  }
  acceptConversation(_t: string, convId: number): Promise<void> {
    this.acceptCalls.push(Number(convId));
    return Promise.resolve();
  }
  createConversation(_t: string, userId: number): Promise<{ conversation: { id: number } }> {
    this.createdConvs.push(Number(userId));
    return Promise.resolve({ conversation: { id: 700 + Number(userId) } });
  }
  getUserByHandle(handle: string): Promise<{ user?: { id: number; handle: string; displayName?: string } }> {
    if (handle === 'real_fan') return Promise.resolve({ user: { id: 8801, handle: 'real_fan', displayName: '老粉' } });
    return Promise.reject(new Error('404'));
  }
  getUserPosts(): Promise<{ items: unknown[]; nextCursor: null }> {
    return Promise.resolve({ items: [], nextCursor: null });
  }
  getNotifications(): Promise<{ items: unknown[]; nextCursor: null }> {
    return Promise.resolve({ items: [], nextCursor: null });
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
const [day, owl] = registry.getAll() as [Entity, Entity];
const api = new FakeApi();
const runtime = new WorldRuntime();
const SIM0 = Date.parse('2026-07-11T12:00:00'); // 正午（day_girl 在线、night_owl 只在 9 点档在线）
const MIN = 60_000;

/** 脚本化 provider：按队列吐工具调用，队尽收尾。 */
class FakeProvider {
  requests: Array<{ system: string; user: string }> = [];
  constructor(private script: Array<{ name: string; input: Record<string, unknown> }>) {}
  private i = 0;
  chat(reqq: { system?: string; messages: Array<{ role: string; content: unknown }> }): Promise<LLMResponse> {
    const first = reqq.messages.find((m) => m.role === 'user');
    this.requests.push({ system: String(reqq.system ?? ''), user: typeof first?.content === 'string' ? first.content : JSON.stringify(first?.content ?? '') });
    const usage = { inputTokens: 1, outputTokens: 1 };
    const step = this.script[this.i++];
    if (step) {
      return Promise.resolve({ content: [{ type: 'tool_use', id: `t${this.i}`, name: step.name, input: step.input }], stopReason: 'tool_use', usage } as unknown as LLMResponse);
    }
    return Promise.resolve({ content: [{ type: 'text', text: '好了。' }], stopReason: 'end_turn', usage } as unknown as LLMResponse);
  }
}

function runnerWith(provider: FakeProvider): DmRoundRunner {
  const llm = { resolve: (role: string) => (role === 'rp' ? { provider, model: 'fake' } : null) } as unknown as LlmResolver;
  return new DmRoundRunner(llm, {} as LLMScheduler, tuning, trace, store, api as unknown as ApiClient, dataDir, 'k');
}
const dmCtx: DmCtx = { simNow: SIM0, statusQueue: null, log: () => {} };

async function run(): Promise<void> {
  console.log('A. 收件调度');
  const inbox = new DmInbox(api as unknown as ApiClient, tuning, runtime, runnerWith(new FakeProvider([])), null);
  const T0 = SIM0 - 60 * MIN;
  api.convsByToken.set('tok:9401', [
    { id: 11, unreadCount: 1, state: 'inbox', lastMessage: { id: 501, senderId: 8801, createdAt: SIM0 - 5 * MIN }, otherParticipant: { id: 8801, handle: 'real_fan', displayName: '老粉' } },
  ]);
  await inbox.scanEntity(day, SIM0, 1);
  let p = inbox.pendingSnapshot();
  ok(p.length === 1 && p[0]!.dueAtSim === SIM0 - 5 * MIN + (3 + 10) * MIN, 'A1 排程 = 最后一条 + 攒批 3 分钟 + 延迟 10 分钟');
  // 新消息 → 顺延合并
  api.convsByToken.get('tok:9401')![0]!.lastMessage = { id: 502, senderId: 8801, createdAt: SIM0 };
  await inbox.scanEntity(day, SIM0, 2);
  p = inbox.pendingSnapshot();
  ok(p.length === 1 && p[0]!.dueAtSim === SIM0 + 13 * MIN && p[0]!.lastMsgId === 502, 'A2 连发攒批：新消息顺延合并（不另开一条）');
  // 最新是自己发的 → 不排
  api.convsByToken.set('tok:9402', [
    { id: 12, unreadCount: 1, state: 'inbox', lastMessage: { id: 503, senderId: 9402, createdAt: SIM0 }, otherParticipant: { id: 8801, handle: 'real_fan' } },
  ]);
  await inbox.scanEntity(owl, SIM0, 3);
  ok(inbox.pendingSnapshot().length === 1, 'A3 最新一条是自己发的：不欠回复不排');
  // 到点触发（在线）：update 走全流程——runner 用空脚本 provider（decline 都不发也无妨，只断言触发）
  const tick = (simTime: number): TickContext => ({ simTime, tickNumber: 9 } as TickContext);
  await inbox.update(registry.getAll(), tick(SIM0 + 14 * MIN));
  ok(inbox.pendingSnapshot().length === 0, 'A4 到点且在线：出队开回合');
  // 离线：night_owl 只有 9 点档在线；正午收到消息、关系浅 → 顺延到明早 9 点档
  api.convsByToken.set('tok:9402', [
    { id: 13, unreadCount: 1, state: 'inbox', lastMessage: { id: 504, senderId: 8801, createdAt: SIM0 }, otherParticipant: { id: 8801, handle: 'real_fan' } },
  ]);
  await inbox.scanEntity(owl, SIM0, 4);
  await inbox.update(registry.getAll(), tick(SIM0 + 14 * MIN));
  p = inbox.pendingSnapshot();
  const next9 = new Date(SIM0); next9.setHours(9, 0, 0, 0); next9.setDate(next9.getDate() + 1);
  ok(p.length === 1 && p[0]!.dueAtSim >= next9.getTime() && p[0]!.dueAtSim <= next9.getTime() + 20 * MIN, 'A5 离线且关系浅：顺延到她下个在线时段（明早 9 点档）');
  // 好感深 → 睡前也回
  applyInteraction(owl, '8801', 'replied', SIM0, tuning, 'friendly'); // ×20 攒过好感线
  for (let i = 0; i < 19; i++) applyInteraction(owl, '8801', 'replied', SIM0, tuning, 'friendly');
  p[0]!.dueAtSim = SIM0 + 14 * MIN; // 拨回到点
  await inbox.update(registry.getAll(), tick(SIM0 + 15 * MIN));
  ok(inbox.pendingSnapshot().length === 0, 'A6 离线但好感深（她惦记的人）：照回');

  console.log('B. 私聊回合');
  api.messages.set(11, [
    { id: 501, sender: { id: 8801, handle: 'real_fan', displayName: '老粉' }, content: '那期视频看了三遍', createdAt: SIM0 - 5 * MIN },
    { id: 502, sender: { id: 8801, handle: 'real_fan', displayName: '老粉' }, content: '下期什么时候出？', createdAt: SIM0 },
  ]);
  const prov1 = new FakeProvider([
    { name: 'send_dm', input: { content: '哈哈谢谢，剪到一半了' } },
    { name: 'send_dm', input: { content: '周末应该能出' } },
  ]);
  const r1 = await runnerWith(prov1).runRound(day, dmCtx, { kind: 'reply', wake: { conversationId: 11, otherId: '8801', otherHandle: 'real_fan', otherName: '老粉' } });
  ok(r1?.sent.length === 2 && api.sent.filter((s) => s.convId === 11).length === 2, 'B1 连发两条真落私信接口');
  ok(api.readCalls.includes(11), 'B2 回完标已读（服务端回执即水位线）');
  ok(prov1.requests[0]!.user.includes('下期什么时候出') && prov1.requests[0]!.user.includes('<mechanics>'), 'B3 会话全量与私聊玩法块进上下文');
  ok(day.recentEvents.some((e) => e.kind === 'dm_received') && day.recentEvents.some((e) => e.kind === 'own_dm_sent'), 'B4 dm_received/own_dm_sent 进近身事件流水');
  ok((day.relationships.get('8801')?.affinity ?? 0) > 0, 'B5 私聊累积关系');
  // 已读不回
  const readsBefore = api.readCalls.filter((c) => c === 11).length;
  const prov2 = new FakeProvider([{ name: 'decline', input: { reason: '在外面拍片，回头再说' } }]);
  const r2 = await runnerWith(prov2).runRound(day, dmCtx, { kind: 'reply', wake: { conversationId: 11, otherId: '8801', otherHandle: 'real_fan' } });
  ok(r2?.sent.length === 0 && r2?.declined?.includes('拍片') === true && api.readCalls.filter((c) => c === 11).length === readsBefore + 1, 'B6 已读不回合法：不发但标已读');
  // 消息请求先收下
  const prov3 = new FakeProvider([{ name: 'send_dm', input: { content: '你好呀' } }]);
  await runnerWith(prov3).runRound(day, dmCtx, { kind: 'reply', wake: { conversationId: 31, otherId: '8802', otherHandle: 'stranger', state: 'request' } });
  ok(api.acceptCalls.includes(31), 'B7 陌生人消息请求：打开即收下再看');
  // 单轮连发封顶（3）
  const prov4 = new FakeProvider([
    { name: 'send_dm', input: { content: '1' } }, { name: 'send_dm', input: { content: '2' } },
    { name: 'send_dm', input: { content: '3' } }, { name: 'send_dm', input: { content: '4' } },
  ]);
  const r4 = await runnerWith(prov4).runRound(day, dmCtx, { kind: 'reply', wake: { conversationId: 11, otherId: '8801', otherHandle: 'real_fan' } });
  ok(r4?.sent.length === 3, 'B8 单轮连发封顶（第 4 条被劝收尾）');

  console.log('C. 主动私聊');
  store.upsertIntent(day.profile.userId, { id: 'dm-1', dueAt: SIM0, note: '私下谢谢他一直捧场', dmTo: 'real_fan', status: 'pending', createdAt: SIM0 });
  const prov5 = new FakeProvider([{ name: 'send_dm', input: { content: '突然想说声谢谢，你从第一期就在' } }]);
  const intent = store.listIntents(day.profile.userId).find((i) => i.id === 'dm-1')!;
  await runnerWith(prov5).runRound(day, dmCtx, { kind: 'proactive', intent });
  ok(api.createdConvs.includes(8801), 'C1 主动私聊：解析 handle 建/取会话');
  ok(api.sent.some((s) => s.convId === 700 + 8801 && s.content.includes('谢谢')), 'C2 主动开口真发出');
  const done = store.listIntents(day.profile.userId, { status: 'all' }).find((i) => i.id === 'dm-1');
  ok(done?.status === 'done' && done.dmTo === 'real_fan', 'C3 意向标 done 且 dmTo 落库（npc-state.db v12）');
  store.upsertIntent(day.profile.userId, { id: 'dm-2', dueAt: SIM0, note: 'x', dmTo: 'ghost', status: 'pending', createdAt: SIM0 });
  const intent2 = store.listIntents(day.profile.userId).find((i) => i.id === 'dm-2')!;
  const r6 = await runnerWith(new FakeProvider([])).runRound(day, dmCtx, { kind: 'proactive', intent: intent2 });
  ok(r6 === null && store.listIntents(day.profile.userId).find((i) => i.id === 'dm-2') === undefined, 'C4 查无此人：意向作废（skipped）不硬凑');

  console.log('D. schema');
  const schema = describeAgentPrompts();
  const dm = schema.agents.find((a) => a.id === 'dm_round');
  ok(!!dm && dm.tools.some((t) => t.name === 'send_dm') && dm.blocks.some((b) => b.key === 'mechanics'), 'D1 dm_round 注册进覆盖面板 schema');
  ok(dmToolDefs().length === 2 && DM_MECHANICS.includes('send_dm'), 'D2 工具面两件、玩法块自洽');

  store.close();
  trace.close();
  rmSync(worldDir, { recursive: true, force: true });
  console.log(`\nsmoke:dm ${failed === 0 ? 'ALL GREEN' : 'FAILED'} — ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

run().catch((err) => { console.error(err); process.exit(1); });
