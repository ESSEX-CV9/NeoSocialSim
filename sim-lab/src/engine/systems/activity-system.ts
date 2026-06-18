import { get } from '../tuning';
import { hourOfDay } from '../util';
import type { ActivityState, NpcRuntime } from '../types';

/**
 * ActivitySystem（Layer 5 FSM）的纯转移助手：在线判定、状态切换、超时、转移概率。
 * 不 import 行为系统（posting/reply），由 engine 编排时调用，避免循环依赖。
 */

/** 当前作息强度 0..1（profile.activeHours 覆盖优先，否则按 chronotype 曲线）。 */
export function activityLevel(npc: NpcRuntime, simTime: number): number {
  const hour = hourOfDay(simTime);
  const override = npc.profile.activeHours;
  if (override && override.length === 24) return override[hour] ?? 0;
  const curves = get<Record<string, number[]>>('npc.chronotypeCurves');
  return curves[npc.profile.chronotype]?.[hour] ?? 0;
}

/** 此刻是否在线（作息强度过阈值）。 */
export function isOnline(npc: NpcRuntime, simTime: number): boolean {
  return activityLevel(npc, simTime) >= get<number>('npc.onlineThreshold');
}

export function setState(
  npc: NpcRuntime,
  state: ActivityState,
  simTime: number,
  opts?: { targetPostId?: string; targetUserId?: number },
): void {
  npc.activity = { state, enteredAt: simTime };
  if (opts?.targetPostId !== undefined) npc.activity.targetPostId = opts.targetPostId;
  if (opts?.targetUserId !== undefined) npc.activity.targetUserId = opts.targetUserId;
}

/** 该状态是否超过其最大停留时长（无配置则永不超时）。 */
export function stateExpired(npc: NpcRuntime, simTime: number): boolean {
  const max = get<Record<string, number>>('activity.stateMaxDuration')[npc.activity.state];
  if (max === undefined) return false;
  return npc.activity.enteredAt + max < simTime;
}

/** Lurking → Browsing 概率/tick：基础 + energy 系数。 */
export function pLurkingToBrowsing(npc: NpcRuntime): number {
  const t = get<{ baseProbPerTick: number; energyFactor: number }>('activity.transitions.Lurking_to_Browsing');
  return t.baseProbPerTick + npc.mood.energy * t.energyFactor;
}

/** Browsing → Composing 概率/tick：基础 + boredom + socialNeed，受发帖冷却门控。 */
export function pBrowsingToComposing(npc: NpcRuntime, simTime: number): number {
  const t = get<{
    cooldownMs: number;
    baseProbPerTick: number;
    boredomFactor: number;
    socialNeedFactor: number;
  }>('activity.transitions.Browsing_to_Composing');
  if (simTime - npc.lastPostAt < t.cooldownMs) return 0;
  return t.baseProbPerTick + npc.mood.boredom * t.boredomFactor + npc.persona.socialNeed * t.socialNeedFactor;
}

/** 进 Beefing 的易燃门槛：被挑衅时 volatility 是否够高。 */
export function shouldEscalateToBeef(npc: NpcRuntime): boolean {
  const t = get<{ volatilityFactor: number; minVolatility: number }>('activity.transitions.InThread_to_Beefing');
  if (npc.mood.volatility < t.minVolatility) return false;
  return true;
}
