import { get } from '../tuning';
import { hourOfDay } from '../util';
import type { ActivityState, NpcRuntime } from '../types';

/**
 * ActivitySystem（Layer 5 FSM）的纯转移助手：在线判定、状态切换、超时、转移概率。
 * 不 import 行为系统（posting/reply），由 engine 编排时调用，避免循环依赖。
 */

/** 该号是否 agent（LLM）自主驱动——LLM 自己决定行为+内容，整回合交 agent、不走状态机行为。仅 pure_llm。 */
export function isAgentDriven(npc: NpcRuntime): boolean {
  return npc.profile.drivingMode === 'pure_llm';
}

/**
 * 该号是否「状态机决定行为、LLM 只生成内容」——half_llm。走正常确定性 FSM 决定动作，
 * 但发帖/回复的文本交 LLM（确定性组装作兜底）。
 */
export function usesLlmContent(npc: NpcRuntime): boolean {
  return npc.profile.drivingMode === 'half_llm';
}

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

/**
 * Lurking → Browsing 概率/tick：软地板以下恒为 0（绝不上线），过软地板才按无聊线性爬升。
 * 这样上线必落在 [wakeSoftFloor, boredomWakeFloor] 之间，避免每 tick 概率累积导致很低无聊就被抽中上线。
 * 精力是否够另在 engine 用 wakeThreshold 把门。
 */
export function lurkingWakeProb(npc: NpcRuntime): number {
  const t = get<{ wakeSoftFloor: number; wakeBoredomFactor: number }>('activity.transitions.Lurking_to_Browsing');
  return Math.max(0, npc.mood.boredom - t.wakeSoftFloor) * t.wakeBoredomFactor;
}

/** 无聊到此即保底上线（避免歇够了却因概率一直不上线）。 */
export function boredomWakeFloor(): number {
  return get<{ boredomWakeFloor: number }>('activity.transitions.Lurking_to_Browsing').boredomWakeFloor;
}

/**
 * Browsing → Composing 概率/tick：基础 + boredom + socialNeed，再乘**发帖档位倍率**，受档位冷却门控。
 * 档位（KOL/活跃/普通/潜水）决定一个号发顶层帖的频率量级——人人不再同一套发帖率。
 * 互动（赞/回复）频率不受此限，只压发顶层帖。
 */
export function pBrowsingToComposing(npc: NpcRuntime, simTime: number): number {
  const t = get<{
    baseProbPerTick: number;
    boredomFactor: number;
    socialNeedFactor: number;
  }>('activity.transitions.Browsing_to_Composing');
  const arch = get<Record<string, { composeMult: number; cooldownMs: number }>>('activity.posting.archetypes')[
    npc.archetype
  ];
  if (!arch) return 0;
  if (simTime - npc.lastPostAt < arch.cooldownMs) return 0;
  const drive = t.baseProbPerTick + npc.mood.boredom * t.boredomFactor + npc.persona.socialNeed * t.socialNeedFactor;
  return drive * arch.composeMult;
}

/** 进 Beefing 的易燃门槛：被挑衅时 volatility 是否够高。 */
export function shouldEscalateToBeef(npc: NpcRuntime): boolean {
  const t = get<{ volatilityFactor: number; minVolatility: number }>('activity.transitions.InThread_to_Beefing');
  if (npc.mood.volatility < t.minVolatility) return false;
  return true;
}
