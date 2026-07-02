import type { TuningService } from '../../tuning/tuning-service.js';
import type { Entity } from '../../ecs/types.js';
import type { ActivityState } from '../../state/inner-state.js';
import { hourOfDay, req } from './util.js';

/**
 * ActivitySystem（Layer 5 FSM）的纯转移助手：在线判定、状态切换、超时、转移概率。
 * 不 import 行为系统，由编排器调用。忠实移植自 sim-lab `systems/activity-system.ts`。
 * 适配：作息强度直接读 entity.schedule.activeHours（已由 derive-npc 按 profile/chronotype 派生），
 * 不再在此重新读 chronotype 曲线（等价、且复用既有派生）。
 */

/** 该号是否 agent（LLM）自主驱动——仅 pure_llm。 */
export function isAgentDriven(entity: Entity): boolean {
  return entity.profile.drivingMode === 'pure_llm';
}

/** 该号是否「状态机决定行为、LLM 只生成内容」——half_llm。 */
export function usesLlmContent(entity: Entity): boolean {
  return entity.profile.drivingMode === 'half_llm';
}

/** 当前作息强度 0..1。生活线推演可挂临时覆盖（赶工期通宵——真人作息本就不固定），到期自动回落派生曲线。 */
export function activityLevel(entity: Entity, simTime: number): number {
  const hour = hourOfDay(simTime);
  const ov = entity.scheduleOverride;
  if (ov && simTime < ov.until) return ov.activeHours[hour] ?? 0;
  return entity.schedule.activeHours[hour] ?? 0;
}

/** 此刻是否在线（作息强度过阈值）。 */
export function isOnline(entity: Entity, simTime: number, tuning: TuningService): boolean {
  return activityLevel(entity, simTime) >= req<number>(tuning, 'npc.onlineThreshold');
}

export function setState(
  entity: Entity,
  state: ActivityState,
  simTime: number,
  opts?: { targetPostId?: string; targetUserId?: string },
): void {
  entity.activity = { state, enteredAt: simTime };
  if (opts?.targetPostId !== undefined) entity.activity.targetPostId = opts.targetPostId;
  if (opts?.targetUserId !== undefined) entity.activity.targetUserId = opts.targetUserId;
}

/** 该状态是否超过其最大停留时长（无配置则永不超时）。 */
export function stateExpired(entity: Entity, simTime: number, tuning: TuningService): boolean {
  const max = req<Record<string, number>>(tuning, 'activity.stateMaxDuration')[entity.activity.state];
  if (max === undefined) return false;
  return entity.activity.enteredAt + max < simTime;
}

/**
 * Lurking → Browsing 概率/tick：软地板以下恒为 0，过软地板才按无聊线性爬升。
 * 精力是否够另在编排器用 wakeThreshold 把门。
 */
export function lurkingWakeProb(entity: Entity, tuning: TuningService): number {
  const t = req<{ wakeSoftFloor: number; wakeBoredomFactor: number }>(
    tuning,
    'activity.transitions.Lurking_to_Browsing',
  );
  return Math.max(0, entity.mood.boredom - t.wakeSoftFloor) * t.wakeBoredomFactor;
}

/** 无聊到此即保底上线。 */
export function boredomWakeFloor(tuning: TuningService): number {
  return req<{ boredomWakeFloor: number }>(tuning, 'activity.transitions.Lurking_to_Browsing').boredomWakeFloor;
}

/**
 * Browsing → Composing 概率/tick：基础 + boredom + socialNeed，再乘发帖档位倍率，受档位冷却门控。
 * 互动频率不受此限，只压发顶层帖。
 */
export function pBrowsingToComposing(entity: Entity, simTime: number, tuning: TuningService): number {
  const t = req<{
    baseProbPerTick: number;
    boredomFactor: number;
    socialNeedFactor: number;
  }>(tuning, 'activity.transitions.Browsing_to_Composing');
  const arch = req<Record<string, { composeMult: number; cooldownMs: number }>>(
    tuning,
    'activity.posting.archetypes',
  )[entity.profile.archetype];
  if (!arch) return 0;
  if (simTime - entity.flags.lastPostAt < arch.cooldownMs) return 0;
  const drive =
    t.baseProbPerTick + entity.mood.boredom * t.boredomFactor + entity.profile.persona.socialNeed * t.socialNeedFactor;
  return drive * arch.composeMult;
}

/** 进 Beefing 的易燃门槛：被挑衅时 volatility 是否够高。 */
export function shouldEscalateToBeef(entity: Entity, tuning: TuningService): boolean {
  const t = req<{ volatilityFactor: number; minVolatility: number }>(
    tuning,
    'activity.transitions.InThread_to_Beefing',
  );
  return entity.mood.volatility >= t.minVolatility;
}
