import type { Entity } from '../ecs/types.js';
import type { TuningService } from '../tuning/tuning-service.js';
import { SIM_MS_PER_MINUTE, req } from './sm/util.js';
import { applyMoodEvent } from './sm/mood.js';
import { addMemory } from './sm/memory.js';

/**
 * 死帖判定（设计 docs/m5-npc-state-machine.md）：一条自帖发出 `reaction.deadPostAfterMin` 分钟后
 * **真实互动仍为 0**（赞 + 回复），判它"没人理"、给作者一记失落（ownPostDead 情绪事件）。
 *
 * **注水不算"有人理"**：入参 realLikes/realReplies 是真站计数减去已注入量后的真实互动，故注水
 * 再多也不救死帖——与设计一致。已判过的帖用 own_post_dead 记忆去重（活跃窗口内不重复判）。
 *
 * @returns 本次是否判定为死帖（供冒烟断言）。
 */
export function judgeDeadPost(
  entity: Entity,
  postId: string,
  ageSimMs: number,
  realLikes: number,
  realReplies: number,
  simNow: number,
  tuning: TuningService,
): boolean {
  const deadAfterMin = req<number>(tuning, 'reaction.deadPostAfterMin');
  if (ageSimMs < deadAfterMin * SIM_MS_PER_MINUTE) return false; // 还没到判定时间
  if (realLikes > 0 || realReplies > 0) return false; // 有真实互动 = 活的（注水不算）
  if (entity.memory.some((m) => m.type === 'own_post_dead' && m.postId === postId)) return false; // 已判过
  applyMoodEvent(entity, 'ownPostDead', tuning, simNow);
  addMemory(entity, { type: 'own_post_dead', postId, at: simNow }, tuning);
  return true;
}
