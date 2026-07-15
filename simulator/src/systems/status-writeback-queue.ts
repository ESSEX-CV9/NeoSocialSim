import type { ParamOp, AppliedOp, StatusEvent } from '@socialsim/shared';
import type { Entity } from '../ecs/types.js';
import type { LlmResolver } from '../llm/registry.js';
import type { LLMScheduler } from '../llm/scheduler.js';
import type { TuningService } from '../tuning/tuning-service.js';
import type { TraceSink } from '../trace/trace-sink.js';
import type { NpcStateStore } from '../state/npc-state-store.js';
import { runStatusManage } from '../agents/status.js';
import { applyParamOps } from '../prompt/up-bridge.js';
import { readCharacterProfile } from '../prompt/persona-prompt.js';
import { renderLifeLines } from '../prompt/live-context.js';
import { req } from './sm/util.js';
import { logger } from '../logger.js';

/**
 * Status 回写异步队列（设计 docs/llm-layer/m5-llm-statemachine-bridge.md §4.6 步骤③）。
 *
 * 为什么不在 stepFsm 里 await：正常规模下一个世界可能有多个 pure_llm 账号同时在线，
 * Status 回写是 LLM 调用（几秒级），串行 await 会把 tick 拉到几十秒。
 *
 * 设计：
 * - 事件统一攒批：自己发的帖/回复与收到的互动都经 recordNpcEvent 进实体的待回写列表，
 *   由 maybeFlushStatusEvents（每 tick 统一触发点）按条件打包入队（不阻塞）
 * - 任务携带事件结构（非拼好的字符串），处理时组装 Status 的完整输入：
 *   人设全文 + 可调参数当前值 + 事件相关人的好感现值 + 事件批原文
 *   （docs/llm-layer/m5-context-assembly.md §3.3——判断"这事对她意味着什么"须知道她是谁、现在什么状态）
 * - 独立消费循环按 concurrency 上限并发处理：runStatusManage → applyParamOps → 记轨迹
 * - 队列满时丢弃最旧任务（社交网络不补发昨天的判断）
 * - 所有可调值从 TuningService 读（status.* / context.status.* 命名空间）
 */

export interface WritebackTask {
  entity: Entity;
  /** 攒批的事件（按时间序），处理时拼描述并按 fromUserId 组装关系现值。 */
  events: StatusEvent[];
  simTime: number;
}

export class StatusWritebackQueue {
  private queue: WritebackTask[] = [];
  private inflight = 0;
  private draining = false;

  constructor(
    private llm: LlmResolver,
    private scheduler: LLMScheduler,
    private tuning: TuningService,
    private trace: TraceSink,
    private dataDir: string,
    /** 供取进行中生活线摘要（判断事件冲击的语境）。 */
    private store: NpcStateStore,
  ) {}

  /** 入队一个回写任务。队列满时丢弃最旧的。 */
  enqueue(task: WritebackTask): void {
    const max = req<number>(this.tuning, 'status.maxQueueSize');
    if (this.queue.length >= max) {
      const dropped = this.queue.shift()!;
      logger.warn(`Status 回写队列已满（${max}），丢弃最旧任务 @${dropped.entity.profile.handle}`);
    }
    this.queue.push(task);
    this.drain();
  }

  /** 当前队列长度（含正在处理的）。 */
  get pending(): number {
    return this.queue.length + this.inflight;
  }

  /** 启动消费循环（非阻塞，内部自驱动）。 */
  private drain(): void {
    if (this.draining) return;
    this.draining = true;
    void this.drainLoop();
  }

  private async drainLoop(): Promise<void> {
    const concurrency = req<number>(this.tuning, 'status.concurrency');
    while (this.queue.length > 0 && this.inflight < concurrency) {
      const task = this.queue.shift()!;
      this.inflight++;
      // fire-and-forget 每个任务，允许并发
      void this.process(task).finally(() => {
        this.inflight--;
        // 处理完一个后继续消费
        if (this.queue.length > 0) void this.drainLoop();
      });
    }
    this.draining = false;
  }

  private async process(task: WritebackTask): Promise<void> {
    const { entity, events, simTime } = task;
    const handle = entity.profile.handle;
    try {
      // 按 status 环节解析模型（作者可给回写配便宜档），调 Status agent 让 LLM 判断
      const resolved = this.llm.resolve('status');
      if (!resolved) {
        logger.warn(`Status 回写跳过 @${handle}：status 环节无可用模型`);
        return;
      }
      const eventDesc = `最近发生在你身上的事：\n${events.map((ev, i) => `${i + 1}. ${ev.description}`).join('\n')}`;
      const worldId = this.tuning.worldId;
      const personaText = worldId ? readCharacterProfile(this.dataDir, worldId, handle) : null;
      const relations = relationsDesc(entity, events);
      const lifeLines = this.store.listLifeLines(entity.profile.userId);
      const ops: ParamOp[] = await runStatusManage(
        resolved.provider,
        resolved.model,
        this.scheduler,
        this.tuning,
        entity,
        {
          eventDesc,
          ...(personaText ? { personaText } : {}),
          ...(relations ? { relationsDesc: relations } : {}),
          ...(lifeLines.length ? { lifeLinesDesc: renderLifeLines(lifeLines) } : {}),
        },
      );

      if (ops.length === 0) {
        logger.info(`Status @${handle}：agent 判断无需调整参数`);
        return;
      }

      // 上行桥：把操作翻成数值变化（带 simTime = 记值变化流水 hand='agent'）
      const result = applyParamOps(entity, ops, this.tuning, simTime);

      // 记轨迹
      const summary = result.applied.map((a: AppliedOp) => `${a.param} ${a.note}`).join(', ') || '无变化';
      this.trace.emitAgentLog({
        at: Date.now(),
        simTime,
        kind: 'status_writeback',
        taskLabel: `Status:@${handle}`,
        summary,
        detail: JSON.stringify({ eventDesc, applied: result.applied, rejected: result.rejected }),
      });

      logger.info(`Status @${handle} 回写完成：${summary}`);
    } catch (err) {
      logger.error(`Status 回写失败 @${handle}:`, err);
    }
  }
}

/** 事件相关人的好感现值描述（宿敌的嘲讽和挚友的调侃是两码事）。无相关人返回 null。 */
export function relationsDesc(entity: Entity, events: StatusEvent[]): string | null {
  const seen = new Map<string, string>(); // userId → handle
  for (const ev of events) {
    if (ev.fromUserId && !seen.has(ev.fromUserId)) seen.set(ev.fromUserId, ev.fromHandle ?? ev.fromUserId);
  }
  if (seen.size === 0) return null;
  const lines = [...seen.entries()].map(([userId, handle]) => {
    const aff = entity.relationships.get(userId)?.affinity ?? 0;
    return `- @${handle}：你对 ta 的好感 ${aff.toFixed(0)}（-100 宿敌 … 0 陌生/中性 … +100 挚友）`;
  });
  return lines.join('\n');
}

/**
 * 记一条发生在角色身上的事，双落点：
 * ① 近身事件流水 entity.recentEvents（带原文、喂 RP 上下文，随内态持久化，环形上限 context.recentEventsCap）——所有被驱动账号都记；
 * ② LLM 档账号（pure_llm / half_llm）的待回写列表（经 accumulateStatusEvent，供 Status agent 攒批判断）。
 * forStatus=false 的事件（如点赞，量大不值得逐条让 LLM 判断）只进流水不进回写列表。
 */
export function recordNpcEvent(
  entity: Entity,
  ev: StatusEvent,
  queue: StatusWritebackQueue | null,
  tuning: TuningService,
  forStatus = true,
): void {
  const ringCap = req<number>(tuning, 'context.recentEventsCap');
  const ring = entity.recentEvents;
  while (ring.length >= ringCap) ring.shift();
  ring.push(ev);
  if (forStatus) accumulateStatusEvent(entity, ev, queue, tuning);
}

/**
 * 攒一条待回写事件。只对 LLM 档账号（pure_llm / half_llm——半 LLM 走完整 CA→RP→Status 管线，
 * 设计 bridge §6.2）且系统接了大模型（queue 非 null）时生效——
 * 无 LLM 时不攒，避免列表无人消费越积越多。列表满（status.maxPendingEvents）丢最旧。
 */
export function accumulateStatusEvent(
  entity: Entity,
  ev: StatusEvent,
  queue: StatusWritebackQueue | null,
  tuning: TuningService,
): void {
  const mode = entity.profile.drivingMode;
  if ((mode !== 'pure_llm' && mode !== 'half_llm') || !queue) return;
  const cap = req<number>(tuning, 'status.maxPendingEvents');
  const pending = entity.flags.pendingStatusEvents;
  while (pending.length >= cap) pending.shift();
  pending.push(ev);
}

/**
 * 统一打包触发（每 tick 对在线的 pure_llm 账号调用）：
 * 距上次回写 ≥ status.minIntervalSimMin（模拟时间，频率门）且（攒够 status.minPendingEvents
 * 或 最老事件已等 ≥ status.maxEventAgeSimMin——孤零零一条事件最终也会被判断）时，
 * 把待回写事件按时间序打包入队。
 */
export function maybeFlushStatusEvents(
  entity: Entity,
  queue: StatusWritebackQueue,
  tuning: TuningService,
  simNow: number,
): void {
  const pending = entity.flags.pendingStatusEvents;
  if (pending.length === 0) return;

  const minInterval = req<number>(tuning, 'status.minIntervalSimMin') * 60_000;
  if (simNow - entity.flags.lastStatusWritebackAt < minInterval) return;

  const minEvents = req<number>(tuning, 'status.minPendingEvents');
  const maxAge = req<number>(tuning, 'status.maxEventAgeSimMin') * 60_000;
  const oldestAge = simNow - Math.min(...pending.map((ev) => ev.simTime));
  if (pending.length < minEvents && oldestAge < maxAge) return;

  queue.enqueue({ entity, events: [...pending].sort((a, b) => a.simTime - b.simTime), simTime: simNow });
  entity.flags.lastStatusWritebackAt = simNow;
  entity.flags.pendingStatusEvents = [];
}
