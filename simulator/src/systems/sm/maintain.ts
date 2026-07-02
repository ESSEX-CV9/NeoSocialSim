import type { TuningService } from '../../tuning/tuning-service.js';
import type { Entity } from '../../ecs/types.js';
import { SIM_MS_PER_HOUR, SIM_MS_PER_MINUTE } from './util.js';
import { tickParams } from '../../state/param-engine.js';
import { expireMemory } from './memory.js';
import { decaySalience } from './relationship.js';
import { decaySceneSeen } from './topic.js';
import { setState, stateExpired } from './activity.js';

/**
 * 每 tick 维护：记忆过期、话题厌倦/关系显著度衰减、参数池演化（自衰减/动态/作者公式/派生重算），
 * attention 超时清理。参数池部分（原 decayMood/精力/无聊动态）走通用参数引擎 tickParams（步骤 ①②④）。
 */
export function maintain(entity: Entity, simMinutes: number, simHours: number, simTime: number, tuning: TuningService): void {
  expireMemory(entity, simTime, tuning);
  decaySceneSeen(entity, simMinutes, tuning);
  tickParams(entity, simMinutes, tuning, simTime); // 参数池：自衰减/动态/作者公式(含计数信号)/派生重算 + 夹取
  decaySalience(entity, simHours, tuning);
  if (entity.attention && entity.attention.ttl < simTime) entity.attention = null;
}

/**
 * 启动 Gap Mitigation（见 docs/m5-npc-state-machine.md「Gap Mitigation」）：
 * 进程停过一段（宕机/重启/切世界回来），按停机折算的 sim 分钟一次性折算 mood/精力/无聊/记忆衰减、
 * 清过期 attention、超时的 activity 正常退出。崩溃恢复后世界连贯靠机制保证，不靠叙事合理化。
 */
export function applyGapMitigation(entity: Entity, gapSimMs: number, simTime: number, tuning: TuningService): void {
  if (gapSimMs <= 0) return;
  const simMinutes = gapSimMs / SIM_MS_PER_MINUTE;
  const simHours = gapSimMs / SIM_MS_PER_HOUR;
  tickParams(entity, simMinutes, tuning, simTime); // 一次性折算停机期间的参数池演化
  decaySalience(entity, simHours, tuning);
  decaySceneSeen(entity, simMinutes, tuning);
  expireMemory(entity, simTime, tuning);
  if (entity.attention && entity.attention.ttl < simTime) entity.attention = null;
  // Activity 不强清；若已超时则按正常退出流程退出（Phase 1 简化为回 Offline，FSM 阶段细化）。
  if (stateExpired(entity, simTime, tuning)) setState(entity, 'Offline', simTime);
}
