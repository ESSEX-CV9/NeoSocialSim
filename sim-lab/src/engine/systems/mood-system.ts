import type { PersonaTraits } from '@socialsim/shared';
import { evalDerive, get, type DeriveRule } from '../tuning';
import { clamp } from '../util';
import { MOOD_DIMS, type Mood, type MoodDim, type NpcRuntime } from '../types';

/**
 * MoodSystem（Layer 4）：情绪五维。baseline 由 persona 派生；每 tick 向 baseline 线性回归；
 * 引擎事件（被赞/被怼/撕赢撕输…）瞬时增减。全部系数取自 tuning.mood / tuning.events。
 */

function clampRanges(): Record<MoodDim, [number, number]> {
  return get<Record<MoodDim, [number, number]>>('mood.clamp');
}

/** 由 persona 派生 mood 各维 baseline。 */
export function moodBaseline(persona: PersonaTraits): Mood {
  const rules = get<Record<MoodDim, DeriveRule>>('mood.baseline');
  const ctx = persona as unknown as Record<string, number>;
  const ranges = clampRanges();
  const out = {} as Mood;
  for (const dim of MOOD_DIMS) {
    const r = ranges[dim];
    out[dim] = clamp(evalDerive(rules[dim], ctx), r[0], r[1]);
  }
  return out;
}

/** 初始 mood = baseline。 */
export function initMood(persona: PersonaTraits): Mood {
  return moodBaseline(persona);
}

/** 每 tick：mood 向 baseline 线性回归 simMinutes 分钟的量。 */
export function decayMood(npc: NpcRuntime, simMinutes: number): void {
  const base = moodBaseline(npc.persona);
  const rates = get<Record<MoodDim, number>>('mood.decayPerSimMinute');
  for (const dim of MOOD_DIMS) {
    const cur = npc.mood[dim];
    const target = base[dim];
    const step = rates[dim] * simMinutes;
    if (cur > target) npc.mood[dim] = Math.max(target, cur - step);
    else if (cur < target) npc.mood[dim] = Math.min(target, cur + step);
  }
}

/** 应用一个引擎事件到 mood（valence 类按 insecurity 放大）。 */
export function applyMoodEvent(npc: NpcRuntime, eventKey: string): void {
  const table = get<Record<string, Partial<Record<MoodDim, number>>>>('events');
  const deltas = table[eventKey];
  if (!deltas) return;
  const ranges = clampRanges();
  const insecMult = get<number>('mood.insecurityValenceMult');
  for (const dim of MOOD_DIMS) {
    const d = deltas[dim];
    if (d === undefined) continue;
    const scaled = dim === 'valence' ? d * (1 + npc.persona.insecurity * insecMult) : d;
    const r = ranges[dim];
    npc.mood[dim] = clamp(npc.mood[dim] + scaled, r[0], r[1]);
  }
}
