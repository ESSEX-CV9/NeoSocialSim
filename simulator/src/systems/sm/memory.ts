import type { TuningService } from '../../tuning/tuning-service.js';
import type { Entity } from '../../ecs/types.js';
import type { MemoryEntry } from '../../state/inner-state.js';
import { req } from './util.js';

/**
 * MemorySystem（Layer 5）：最近 N 条影响过自己的事件环形队列，按 sim 时间过期。
 * 只存事件 id/类型/时间，不存内容文本。用于新鲜度抑制（别对同一人刷屏）等。
 * 忠实移植自 sim-lab `systems/memory-system.ts`，操作 entity.memory。
 */

export function addMemory(entity: Entity, entry: MemoryEntry, tuning: TuningService): void {
  entity.memory.push(entry);
  const max = req<number>(tuning, 'memory.maxEntries');
  if (entity.memory.length > max) entity.memory.splice(0, entity.memory.length - max);
}

/** 过期清理：超过 ttl 的条目移除。 */
export function expireMemory(entity: Entity, simTime: number, tuning: TuningService): void {
  const ttl = req<number>(tuning, 'memory.ttlSimMs');
  entity.memory = entity.memory.filter((m) => simTime - m.at <= ttl);
}

/** 最近 window 内是否回过此人；用于回复新鲜度抑制。 */
export function repliedToRecently(
  entity: Entity,
  targetId: string,
  simTime: number,
  tuning: TuningService,
): boolean {
  const window = req<number>(tuning, 'memory.replyNoveltyWindowSimMs');
  return entity.memory.some(
    (m) => m.type === 'replied_to' && m.to === targetId && simTime - m.at <= window,
  );
}
