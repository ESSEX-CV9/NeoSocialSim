import path from 'node:path';
import { rmSync, mkdirSync, writeFileSync } from 'node:fs';
import type { NpcProfile, LlmConfigFile } from '@socialsim/shared';
import { loadConfig } from '../config.js';
import { TuningService } from '../tuning/tuning-service.js';
import { EntityRegistry } from '../ecs/entity-registry.js';
import { LLMScheduler } from '../llm/scheduler.js';
import { createProvider } from '../llm/provider-factory.js';
import { LlmRegistry, type LlmResolver } from '../llm/registry.js';
import type { ApiClient } from '../api-client.js';
import type { EngineCtx } from '../systems/sm/engine-ctx.js';
import type { ContentRequest, ContentSource, RenderedContent } from './types.js';
import type { LLMProvider, LLMResponse } from '../llm/types.js';
import { LlmContentSource, buildTask } from './llm-content-source.js';
import { ContentRouter } from './router.js';
import { runStatusManage, buildStatusUserMessage } from '../agents/status.js';
import { buildCaUserMessage } from '../agents/ca.js';
import { applyParamOps, upBridgeOptions } from '../prompt/up-bridge.js';
import { buildPersonaPrompt } from '../prompt/persona-prompt.js';
import { StatusWritebackQueue, accumulateStatusEvent, maybeFlushStatusEvents, recordNpcEvent, relationsDesc } from '../systems/status-writeback-queue.js';
import { TraceSink } from '../trace/trace-sink.js';
import type { WorldPost } from '../systems/sm/world-view.js';

/**
 * 闭环冒烟（纯本地，scripted FakeProvider，无需 key）：走通 CA 备料 → RP 生成 → Status 回写 → 上行桥落数值
 * → 下行桥提示词随之不同。外加：内容路由按 drivingMode 选实现；provider-factory 由配置造 provider。
 * 跑：npm run smoke:llm-loop -w @socialsim/simulator
 */

let passed = 0, failed = 0;
function ok(cond: boolean, msg: string): void {
  if (cond) { passed++; console.log(`  PASS ${msg}`); }
  else { failed++; console.error(`  FAIL ${msg}`); }
}
const usage = { inputTokens: 1, outputTokens: 1 };

/** 脚本化假大模型：按调用形态返回 CA(工具→文本) / RP(文本) / Status(emit_param_ops 工具调用)。 */
class FakeProvider implements LLMProvider {
  caCalls = 0;
  rpCalls = 0;
  statusCalls = 0;
  chat(params: Parameters<LLMProvider['chat']>[0]): Promise<LLMResponse> {
    if (params.tools?.some((t) => t.name === 'emit_param_ops')) {
      this.statusCalls++;
      return Promise.resolve({
        content: [{ type: 'tool_use', id: 's1', name: 'emit_param_ops', input: { ops: [
          { param: 'valence', kind: 'delta', level: '大', direction: 'down' },
          { param: 'confidence', kind: 'state', anchor: '扫地' },
        ] } }],
        stopReason: 'tool_use', usage,
      });
    }
    if (params.system.includes('research assistant')) {
      this.caCalls++;
      if (this.caCalls === 1) {
        return Promise.resolve({ content: [{ type: 'tool_use', id: 'c1', name: 'browse_timeline', input: { limit: 5 } }], stopReason: 'tool_use', usage });
      }
      return Promise.resolve({ content: [{ type: 'text', text: '（备料）大家在聊新版本，氛围一般，没什么撕的。' }], stopReason: 'end_turn', usage });
    }
    this.rpCalls++;
    return Promise.resolve({ content: [{ type: 'text', text: '【RP生成】今天这套图我太满意了，宝子们冲。' }], stopReason: 'end_turn', usage });
  }
}

/** 最小假社交站：CA 的 browse_timeline 用 getTimeline；近期窗口装配用 getUserPosts。 */
const fakeApi = {
  getTimeline: () => Promise.resolve({ items: [], nextCursor: null }),
  getUserPosts: () => Promise.resolve({ items: [], nextCursor: null }),
} as unknown as ApiClient;

const cfg = loadConfig();
const dataDir = cfg.dataDir;
const WORLD = 'llm-loop-smoke';
const HANDLE = 'aeri_x';
const worldDir = path.join(dataDir, 'worlds', WORLD);
const npcDir = path.join(worldDir, 'npcs', HANDLE);
rmSync(worldDir, { recursive: true, force: true });
mkdirSync(npcDir, { recursive: true });

async function run(): Promise<void> {
  writeFileSync(path.join(npcDir, 'character.yaml'), '人格特质:\n  - 顶流 coser，自信、毒舌、营业在线\n说话方式: |\n  自称我，发图谢摄影 {{摄影师}}。\n', 'utf-8');
  writeFileSync(path.join(npcDir, 'macros.json'), JSON.stringify({ 摄影师: '@KIRA' }), 'utf-8');
  writeFileSync(path.join(npcDir, 'fewshot.yaml'), '- genre: 帖子\n  ctx: 日常\n  examples:\n    - 凌晨四点修图，外卖凉了。\n', 'utf-8');

  const tuning = new TuningService(dataDir);
  tuning.load(WORLD);
  const scheduler = new LLMScheduler();
  const provider = new FakeProvider();
  // 环节解析 stub：所有环节都用同一个假 provider（按环节分模型的解析逻辑由下方 LlmRegistry 断言覆盖）。
  const resolver: LlmResolver = { resolve: () => ({ provider, model: 'fake-model' }), media: () => ({ captionEnabled: false, directVision: false }) };

  const profile: NpcProfile = {
    userId: 6001, handle: HANDLE, drivingMode: 'pure_llm', degradePolicy: 'silent',
    alignment: { lawfulness: -40, morality: -10 }, interests: ['cos'], factions: ['coser'],
    chronotype: 'night', postingArchetype: 'kol',
  };
  const reg = new EntityRegistry();
  const e = reg.register({ userId: '6001', displayName: 'Aeri', profile }, tuning);
  e.auth = { token: 'tok:6001', expiresAt: Date.now() + 3600_000 };
  e.mood.confidence = 80;
  e.mood.valence = 60;

  const SIMNOW = 1_700_000_000_000;
  const storeStub = { listLifeLines: () => [] };
  const ctx = { tuning, simNow: SIMNOW, store: storeStub, log: () => {} } as unknown as EngineCtx;

  // ---- 产出半圈：CA → RP ----
  const llm = new LlmContentSource(resolver, scheduler, fakeApi, dataDir, 'admintok');
  const rc = await llm.render({ entity: e, shape: 'standalone' }, ctx, () => 0.5);
  ok(rc?.source === 'llm' && rc.text === '【RP生成】今天这套图我太满意了，宝子们冲。', `RP 经 CA→RP 产出文本（source=llm）`);
  ok(provider.caCalls >= 2, `CA 跑了 agentic 循环（工具→文本，caCalls=${provider.caCalls}）`);
  ok(provider.rpCalls === 1, `RP 生成调用一次（rpCalls=${provider.rpCalls}）`);

  // ---- 路由：按 drivingMode 选实现（账号类型即驱动模式，无额外开关）----
  const poolStub: ContentSource = { render: () => Promise.resolve({ text: 'POOL', source: 'pool' } as RenderedContent) };
  const req: ContentRequest = { entity: e, shape: 'standalone' };
  // 纯大模型账号 + 系统接了大模型 → 走 llm。
  const withLlm = new ContentRouter({ pool: poolStub, llm });
  ok((await withLlm.render(req, ctx, () => 0.5))?.source === 'llm', '纯大模型账号 + 有 llm 实现 → 路由到 llm');
  // 同账号但系统没接大模型（无 llm 实现）→ null 跳过：纯 LLM 不碰库存也不碰模板池、没有可退的档
  // （m5-content-production.md §6；没配 key 即此路，不花 token 也不出模板腔）。
  const noLlm = new ContentRouter({ pool: poolStub });
  ok((await noLlm.render(req, ctx, () => 0.5)) === null, '纯大模型账号 + 无 llm 实现 → null 跳过（不碰模板池）');
  // 非纯大模型账号（如纯模拟器）即便有 llm 实现也走 pool。
  const simEntity = { ...e, profile: { ...e.profile, drivingMode: 'pure_sim' } } as typeof e;
  ok((await withLlm.render({ entity: simEntity, shape: 'standalone' }, ctx, () => 0.5))?.text === 'POOL', '非纯大模型账号 → 走 pool');

  // ---- 任务两档（设计 m5-context-assembly §3.1 任务块约定）----
  const pureTask = buildTask({ entity: e, shape: 'standalone' });
  ok(!pureTask.includes('Stance:') && !pureTask.includes('Form:'), '纯 LLM 任务只交代事实、不带立场/形态指令');
  const parentPost: WorldPost = { id: 'p1', authorId: '9001', authorHandle: 'bob', authorName: 'Bob', text: '这把薙刀做得也就那样吧', shape: 'standalone', createdAt: SIMNOW - 60_000, rootId: 'p1', likeCount: 0, replyCount: 0, viewCount: 10 };
  const halfE = { ...e, profile: { ...e.profile, drivingMode: 'half_llm' as const } };
  const halfTask = buildTask(
    { entity: halfE as typeof e, shape: 'reply', intent: 'mock', topic: { scene: 'cos圈', bindings: { 主体: '薙刀' } }, parentPost },
    { userId: '9001', handle: 'bob' },
  );
  ok(halfTask.includes('Stance: mock') && halfTask.includes('Topic: cos圈') && halfTask.includes('薙刀'), '半 LLM 任务必带确定性立场与话题');

  // ---- CA 简报（必给全量 + 窗口边界明示）----
  const caMsg = buildCaUserMessage(tuning, { entity: e, personaText: '【人设全文占位】', live: { nowSim: SIMNOW, selfPosts: [] }, taskDetail: pureTask });
  ok(caMsg.includes('【人设全文占位】') && caMsg.includes('last 48 in-world hours'), 'CA 简报含人设全文与近期窗口边界明示');

  // ---- Status 输入（人设 + 参数当前值 + 关系现值）----
  const smsg = buildStatusUserMessage(e, tuning, upBridgeOptions(tuning.viewFor(e.profile.handle)), {
    eventDesc: 'x',
    personaText: '【人设占位】',
    relationsDesc: '- @bob：你对 ta 的好感 -70（-100 宿敌 … +100 挚友）',
    lifeLinesDesc: '- 赶工薙刀（自 6-28，更新于 7-1）：上腻子打磨中',
  });
  ok(smsg.includes('赶工薙刀'), 'Status 输入含进行中生活线摘要');
  ok(smsg.includes('current 80.0') && smsg.includes('current 60.0'), 'Status 输入含可调参数当前值（confidence=80/valence=60）');
  ok(smsg.includes('【人设占位】') && smsg.includes('好感 -70'), 'Status 输入含人设与关系现值');

  // ---- 近身事件流水（recordNpcEvent 双落点 + 环形上限）----
  e.recentEvents.length = 0;
  e.flags.pendingStatusEvents = [];
  const dummyQueueForRecord = new StatusWritebackQueue(resolver, scheduler, tuning, new TraceSink(dataDir), dataDir, storeStub as never);
  recordNpcEvent(e, { kind: 'like_received', simTime: SIMNOW, description: '@bob 赞了你', fromUserId: '9001', fromHandle: 'bob' }, dummyQueueForRecord, tuning, false);
  ok(e.recentEvents.length === 1 && e.flags.pendingStatusEvents.length === 0, '点赞只进近身流水、不进回写列表（forStatus=false）');
  recordNpcEvent(e, { kind: 'reply_received', simTime: SIMNOW, description: '@bob 回复了你', fromUserId: '9001', fromHandle: 'bob' }, dummyQueueForRecord, tuning);
  ok(e.recentEvents.length === 2 && e.flags.pendingStatusEvents.length === 1, '回复双落点：近身流水 + 回写列表');
  for (let i = 0; i < 60; i++) recordNpcEvent(e, { kind: 'like_received', simTime: SIMNOW + i, description: `x${i}` }, null, tuning, false);
  ok(e.recentEvents.length === 50, `近身流水环形上限 context.recentEventsCap（${e.recentEvents.length}）`);
  e.relationships.set('9001', { affinity: -70, salience: 0.5, lastInteractedAt: 0 });
  const rd = relationsDesc(e, [{ kind: 'reply_received', simTime: SIMNOW, description: 'x', fromUserId: '9001', fromHandle: 'bob' }]);
  ok(!!rd && rd.includes('-70') && rd.includes('@bob'), '关系现值按事件相关人生成（好感 -70）');
  e.recentEvents.length = 0;
  e.flags.pendingStatusEvents = [];

  // ---- 回写半圈：Status → 上行桥 → 数值 → 下行桥提示词随之不同 ----
  const promptBefore = buildPersonaPrompt(dataDir, WORLD, e, '发一条顶层帖', tuning).system;
  const ops = await runStatusManage(provider, 'fake-model', scheduler, tuning, e, { eventDesc: '被一群人围着嘲讽"就会恰饭"，原帖还被大佬阴阳转发' });
  ok(ops.length === 2, `Status agent 经 tool 产出 ${ops.length} 条参数操作`);
  const beforeConf = e.mood.confidence!;
  const res = applyParamOps(e, ops, tuning);
  ok(res.applied.length === 2, '上行桥落了 2 条操作');
  ok(e.mood.confidence! < beforeConf && Math.abs(e.mood.confidence! - 5) < 0.01, `confidence 被"扫地"档拽到底 ${beforeConf}→${e.mood.confidence}`);
  ok(e.mood.valence! < 60, `valence 被大幅下降 60→${e.mood.valence}`);
  const promptAfter = buildPersonaPrompt(dataDir, WORLD, e, '发一条顶层帖', tuning).system;
  ok(promptBefore.includes('状态足') && promptAfter.includes('有点虚'), '下行桥提示词随回写改变（自信档 状态足→有点虚）');
  ok(promptBefore !== promptAfter, '闭环合上：回写改了数值、下一圈提示词不同');

  // ---- 接通：provider 工厂 + 注册表按调用环节解析（不发网络，实例创建不联网）----
  const p = createProvider('anthropic', 'x');
  ok(typeof p.chat === 'function', 'provider 工厂由来源造出 provider（接通大模型层）');

  // 故意用旧 v1 形态（source 四值 + 裸字符串模型）：fromConfig 的规范化单点须把它升格为 v2
  const regCfg = {
    providers: [
      { id: 'a', name: 'A', source: 'anthropic', baseUrl: '', apiKey: 'ka', models: ['big'] },
      { id: 'd', name: 'D', source: 'deepseek', baseUrl: '', apiKey: 'kd', models: ['cheap', 'v4pro'] },
    ],
    highModel: 'a|big',
    lowModel: 'd|cheap',
  };
  const reg1 = LlmRegistry.fromConfig(regCfg);
  ok(reg1.resolve('rp')?.model === 'big', '环节缺省档：rp 默认走 high（big）');
  ok(reg1.resolve('ca')?.model === 'big', '环节缺省档：ca 默认走 high（big）');
  ok(reg1.resolve('status')?.model === 'cheap', '环节缺省档：status 默认走 low（cheap）');
  ok(reg1.resolve('status')!.provider !== reg1.resolve('rp')!.provider, 'High/Low 分属两家时各用各的提供商实例（修旧加载器错配）');
  const reg2 = LlmRegistry.fromConfig({ ...regCfg, roles: { status: 'd|v4pro', rp: 'nope|x' } });
  ok(reg2.resolve('status')?.model === 'v4pro', 'roles 直指某提供商的某个模型（status→d|v4pro）');
  ok(reg2.resolve('rp')?.model === 'big', '无效直指逐级回退到 high 档');

  // ---- StatusWritebackQueue 异步闭环：入队后异步处理、参数真的变了 ----
  const trace = new TraceSink(dataDir);
  trace.setWorld(WORLD);
  // 重置参数到已知值
  e.mood.confidence = 80;
  e.mood.valence = 60;
  const queue = new StatusWritebackQueue(resolver, scheduler, tuning, trace, dataDir, storeStub as never);
  queue.enqueue({ entity: e, events: [{ kind: 'reply_received', simTime: SIMNOW, description: '你被一群人围着嘲讽“就会恰饭”', fromUserId: '9001', fromHandle: 'bob' }], simTime: SIMNOW });
  // 等异步处理完成
  await new Promise((r) => setTimeout(r, 200));
  ok(e.mood.confidence! < 80, `队列异步回写后 confidence 变了（${e.mood.confidence}）`);
  ok(e.mood.valence! < 60, `队列异步回写后 valence 变了（${e.mood.valence}）`);
  ok(queue.pending === 0, `队列处理完毕（pending=${queue.pending}）`);

  // ---- 统一打包：攒批 / 频率门 / 超龄兜底 / 泄漏修复 ----
  const T0 = 1_700_000_000_000;
  e.flags.pendingStatusEvents = [];
  e.flags.lastStatusWritebackAt = 0;
  // 未接大模型（队列 null）不攒——修列表无人消费的泄漏。
  accumulateStatusEvent(e, { kind: 'reply_received', simTime: T0, description: 'x' }, null, tuning);
  ok(e.flags.pendingStatusEvents.length === 0, '未接大模型时不攒事件（修泄漏）');
  // 非 pure_llm 账号不攒。
  const simE = { ...e, profile: { ...e.profile, drivingMode: 'pure_sim' as const }, flags: { ...e.flags, pendingStatusEvents: [] } };
  accumulateStatusEvent(simE as typeof e, { kind: 'reply_received', simTime: T0, description: 'x' }, queue, tuning);
  ok(simE.flags.pendingStatusEvents.length === 0, '非 pure_llm 账号不攒事件');
  // 1 条且未超龄：不触发（攒批下限 minPendingEvents=2）。
  accumulateStatusEvent(e, { kind: 'own_post_published', simTime: T0, description: '你发了一条帖：「测试」' }, queue, tuning);
  maybeFlushStatusEvents(e, queue, tuning, T0 + 61 * 60_000);
  ok(e.flags.pendingStatusEvents.length === 1 && queue.pending === 0, '1 条且未超龄不触发（攒批下限）');
  // 第 2 条到（自己发的回复也算事件）：打包入队、列表清空、参数真变。
  e.mood.confidence = 80;
  e.mood.valence = 60;
  accumulateStatusEvent(e, { kind: 'own_reply_sent', simTime: T0 + 60_000, description: '你回复了 @bob 的帖「x」：「y」' }, queue, tuning);
  maybeFlushStatusEvents(e, queue, tuning, T0 + 62 * 60_000);
  ok(e.flags.pendingStatusEvents.length === 0, '攒够 2 条统一打包入队（列表清空）');
  await new Promise((r) => setTimeout(r, 200));
  ok(e.mood.confidence! < 80, `打包回写后参数真变（confidence=${e.mood.confidence}）`);
  ok(e.flags.lastStatusWritebackAt === T0 + 62 * 60_000, '回写时刻已刷新（频率门基准）');
  // 频率门：距上次回写不足 minIntervalSimMin，攒够也不触发。
  accumulateStatusEvent(e, { kind: 'reply_received', simTime: T0 + 63 * 60_000, description: 'a' }, queue, tuning);
  accumulateStatusEvent(e, { kind: 'reply_received', simTime: T0 + 63 * 60_000, description: 'b' }, queue, tuning);
  maybeFlushStatusEvents(e, queue, tuning, T0 + 70 * 60_000);
  ok(e.flags.pendingStatusEvents.length === 2, '频率门：距上次回写不足 minIntervalSimMin 不触发');
  // 超龄兜底：孤零零 1 条等过 maxEventAgeSimMin 也会被打包判断。
  e.flags.pendingStatusEvents = [{ kind: 'own_post_published', simTime: T0 + 63 * 60_000, description: '你发了一条帖：「孤帖」' }];
  maybeFlushStatusEvents(e, queue, tuning, T0 + (63 + 181) * 60_000);
  ok(e.flags.pendingStatusEvents.length === 0, '单条超龄（maxEventAgeSimMin）兜底触发');
  await new Promise((r) => setTimeout(r, 200));
  ok(queue.pending === 0, `打包任务全部处理完毕（pending=${queue.pending}）`);
  trace.close();
}

run()
  .catch((err) => { console.error(err); failed++; })
  .finally(() => {
    rmSync(worldDir, { recursive: true, force: true });
    console.log(`\n${failed === 0 ? 'OK' : 'FAILED'} — ${passed} passed, ${failed} failed`);
    process.exit(failed === 0 ? 0 : 1);
  });
