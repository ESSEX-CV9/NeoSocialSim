import type { ParamOp, AppliedOp, StatusEvent } from '@socialsim/shared';
import type { Entity } from '../ecs/types.js';
import type { LlmResolver } from '../llm/registry.js';
import type { LLMScheduler } from '../llm/scheduler.js';
import type { TuningService } from '../tuning/tuning-service.js';
import type { TraceSink } from '../trace/trace-sink.js';
import { runStatusManage } from '../agents/status.js';
import { applyParamOps } from '../prompt/up-bridge.js';
import { req } from './sm/util.js';
import { logger } from '../logger.js';

/**
 * Status 回写异步队列（设计 docs/llm-layer/m5-llm-statemachine-bridge.md §4.6 步骤③）。
 *
 * 为什么不在 stepFsm 里 await：正常规模下一个世界可能有多个 pure_llm 账号同时在线，
 * Status 回写是 LLM 调用（几秒级），串行 await 会把 tick 拉到几十秒。
 *
 * 设计：
 * - 事件统一攒批：自己发的帖/回复、收到的互动都经 accumulateStatusEvent 进实体的待回写列表，
 *   由 maybeFlushStatusEvents（每 tick 统一触发点）按条件打包入队（不阻塞）
 * - 独立消费循环按 concurrency 上限并发处理：runStatusManage → applyParamOps → 记轨迹
 * - 队列满时丢弃最旧任务（社交网络不补发昨天的判断）
 * - 所有可调值从 TuningService 读（status.* 命名空间）
 */

export interface WritebackTask {
  entity: Entity;
  eventDesc: string;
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
    const { entity, eventDesc, simTime } = task;
    const handle = entity.profile.handle;
    try {
      // 按 status 环节解析模型（作者可给回写配便宜档），调 Status agent 让 LLM 判断
      const resolved = this.llm.resolve('status');
      if (!resolved) {
        logger.warn(`Status 回写跳过 @${handle}：status 环节无可用模型`);
        return;
      }
      const ops: ParamOp[] = await runStatusManage(
        resolved.provider,
        resolved.model,
        this.scheduler,
        this.tuning,
        entity,
        eventDesc,
      );

      if (ops.length === 0) {
        logger.info(`Status @${handle}：agent 判断无需调整参数`);
        return;
      }

      // 上行桥：把操作翻成数值变化
      const result = applyParamOps(entity, ops, this.tuning);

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

/**
 * 攒一条待回写事件。只对 pure_llm 且系统接了大模型（queue 非 null）的账号生效——
 * 无 LLM 时不攒，避免列表无人消费越积越多。列表满（status.maxPendingEvents）丢最旧。
 */
export function accumulateStatusEvent(
  entity: Entity,
  ev: StatusEvent,
  queue: StatusWritebackQueue | null,
  tuning: TuningService,
): void {
  if (entity.profile.drivingMode !== 'pure_llm' || !queue) return;
  const cap = req<number>(tuning, 'status.maxPendingEvents');
  const pending = entity.flags.pendingStatusEvents;
  while (pending.length >= cap) pending.shift();
  pending.push(ev);
}

/**
 * 统一打包触发（每 tick 对在线的 pure_llm 账号调用）：
 * 距上次回写 ≥ status.minIntervalSimMin（模拟时间，频率门）且（攒够 status.minPendingEvents
 * 或 最老事件已等 ≥ status.maxEventAgeSimMin——孤零零一条事件最终也会被判断）时，
 * 把待回写事件按时间序打包成一段「最近发生在你身上的事」入队。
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

  const lines = [...pending]
    .sort((a, b) => a.simTime - b.simTime)
    .map((ev, i) => `${i + 1}. ${ev.description}`);
  queue.enqueue({ entity, eventDesc: `最近发生在你身上的事：\n${lines.join('\n')}`, simTime: simNow });
  entity.flags.lastStatusWritebackAt = simNow;
  entity.flags.pendingStatusEvents = [];
}
