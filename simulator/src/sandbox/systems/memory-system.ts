import { get } from '../tuning.js';
import type { MemoryEntry, NpcRuntime } from '../types.js';

/**
 * MemorySystem（Layer 5）：最近 N 条影响过自己的事件环形队列，按 sim 时间过期。
 * 只存事件 id/类型/时间，不存内容文本。用于新鲜度抑制（别对同一人刷屏）等。
 */

export function addMemory(npc: NpcRuntime, entry: MemoryEntry): void {
  npc.memory.push(entry);
  const max = get<number>('memory.maxEntries');
  if (npc.memory.length > max) npc.memory.splice(0, npc.memory.length - max);
}

/** 过期清理：超过 ttl 的条目移除。 */
export function expireMemory(npc: NpcRuntime, simTime: number): void {
  const ttl = get<number>('memory.ttlSimMs');
  npc.memory = npc.memory.filter((m) => simTime - m.at <= ttl);
}

/** 最近 window 内是否回过此人；用于回复新鲜度抑制。 */
export function repliedToRecently(npc: NpcRuntime, targetId: number, simTime: number): boolean {
  const window = get<number>('memory.replyNoveltyWindowSimMs');
  return npc.memory.some(
    (m) => m.type === 'replied_to' && m.to === targetId && simTime - m.at <= window,
  );
}
