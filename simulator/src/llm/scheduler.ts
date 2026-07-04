import { logger } from '../logger.js';

export type TaskPriority = 'urgent' | 'normal' | 'low';

interface QueuedTask<T> {
  priority: TaskPriority;
  label: string;
  fn: () => Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
  enqueuedAt: number;
}

const PRIORITY_ORDER: Record<TaskPriority, number> = { urgent: 0, normal: 1, low: 2 };
/**
 * 软过期默认值（真实时间 ms）；世界加载时按 tuning `scheduler.softExpireMs` 覆盖（setSoftExpire）。
 * urgent（对真人的响应）默认不过期——真人等得起迟到的回复，等不起石沉大海。
 */
const DEFAULT_SOFT_EXPIRE: Record<TaskPriority, number> = { urgent: Infinity, normal: 5 * 60_000, low: 15 * 60_000 };

export class LLMScheduler {
  private queue: QueuedTask<unknown>[] = [];
  private running = 0;
  private readonly maxConcurrent: number;
  private softExpireMs: Record<TaskPriority, number> = { ...DEFAULT_SOFT_EXPIRE };

  constructor(maxConcurrent = 2) {
    this.maxConcurrent = maxConcurrent;
  }

  /** 按优先级配置软过期（批量补水等低优任务耐延迟、可给更长）。部分给值即部分覆盖。 */
  setSoftExpire(ms: Partial<Record<TaskPriority, number>>): void {
    this.softExpireMs = { ...this.softExpireMs, ...ms };
  }

  enqueue<T>(priority: TaskPriority, label: string, fn: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.queue.push({ priority, label, fn, resolve: resolve as (v: unknown) => void, reject, enqueuedAt: Date.now() });
      this.queue.sort((a, b) => PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority]);
      logger.info(`[Scheduler] Enqueued "${label}" (${priority}), queue size: ${this.queue.length}`);
      this.drain();
    });
  }

  private drain(): void {
    while (this.running < this.maxConcurrent && this.queue.length > 0) {
      const now = Date.now();
      const fresh = (t: QueuedTask<unknown>): boolean => now - t.enqueuedAt < this.softExpireMs[t.priority];
      const idx = this.queue.findIndex((t) => fresh(t));
      if (idx < 0) {
        const expired = this.queue.shift()!;
        logger.warn(`[Scheduler] Expired "${expired.label}" (waited ${((now - expired.enqueuedAt) / 1000).toFixed(0)}s)`);
        expired.reject(new Error('Task expired'));
        continue;
      }

      const task = this.queue.splice(idx, 1)[0]!;
      this.running++;
      task.fn()
        .then(v => task.resolve(v))
        .catch(e => task.reject(e))
        .finally(() => { this.running--; this.drain(); });
    }
  }

  getQueueSize(): number { return this.queue.length; }
  getRunningCount(): number { return this.running; }
}
