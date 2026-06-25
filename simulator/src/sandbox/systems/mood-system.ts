import type { PersonaTraits } from '@socialsim/shared';
import { evalDerive, get, type DeriveRule } from '../tuning.js';
import { clamp } from '../util.js';
import { MOOD_DIMS, type Mood, type MoodDim, type NpcRuntime } from '../types.js';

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

/** 每 tick：mood 向 baseline 线性回归 simMinutes 分钟的量。energy/boredom 除外（各自动态接管）。 */
export function decayMood(npc: NpcRuntime, simMinutes: number): void {
  const base = moodBaseline(npc.persona);
  const rates = get<Record<MoodDim, number>>('mood.decayPerSimMinute');
  const confEase = get<number>('mood.confidenceEasePerMin');
  for (const dim of MOOD_DIMS) {
    if (dim === 'energy' || dim === 'boredom') continue;
    const cur = npc.mood[dim];
    const target = base[dim];
    // 自信用指数缓动向基础自信(egoSize)靠拢：状态好/差持续一段再慢慢飘回，更像"这阵子状态"。
    if (dim === 'confidence') {
      npc.mood.confidence = cur + (target - cur) * Math.min(1, confEase * simMinutes);
      continue;
    }
    // 其余维度线性回归。
    const step = rates[dim] * simMinutes;
    if (cur > target) npc.mood[dim] = Math.max(target, cur - step);
    else if (cur < target) npc.mood[dim] = Math.min(target, cur + step);
  }
}

interface EnergyDyn {
  costPerMin: Record<string, number>;
  composeCost: number;
  replyCost: number;
  restRegenPerMin: number;
  tiredThreshold: number;
  wakeThreshold: number;
}

/** 精力动态：活动状态按 costPerMin 扣、休息态回血到基线。每 tick 调用。 */
export function applyEnergyDynamics(npc: NpcRuntime, simMinutes: number): void {
  const dyn = get<EnergyDyn>('mood.energy');
  const cost = dyn.costPerMin[npc.activity.state];
  if (cost !== undefined) {
    npc.mood.energy = Math.max(0, npc.mood.energy - cost * simMinutes);
  } else {
    const cap = moodBaseline(npc.persona).energy;
    npc.mood.energy = Math.min(cap, npc.mood.energy + dyn.restRegenPerMin * simMinutes);
  }
}

/** 一次性精力开销（发帖 / 回复等动作触发）。 */
export function spendEnergy(npc: NpcRuntime, amount: number): void {
  npc.mood.energy = Math.max(0, npc.mood.energy - amount);
}

export function energyThresholds(): { tired: number; wake: number } {
  const dyn = get<EnergyDyn>('mood.energy');
  return { tired: dyn.tiredThreshold, wake: dyn.wakeThreshold };
}

export function energyCosts(): { compose: number; reply: number } {
  const dyn = get<EnergyDyn>('mood.energy');
  return { compose: dyn.composeCost, reply: dyn.replyCost };
}

/** 无聊动态：在线时随时间涨（耐心高涨得慢），上限 100。Offline 不涨。 */
export function applyBoredomDynamics(npc: NpcRuntime, simMinutes: number): void {
  if (npc.activity.state === 'Offline') return;
  const dyn = get<{ gainPerMin: number; attentionSpanDamp: number }>('mood.boredom');
  const damp = Math.max(0, 1 - npc.persona.attentionSpan * dyn.attentionSpanDamp);
  npc.mood.boredom = Math.min(100, npc.mood.boredom + dyn.gainPerMin * damp * simMinutes);
}

/** 发帖后把无聊清到 resetTo（找到事干了、不无聊了）。 */
export function resetBoredom(npc: NpcRuntime): void {
  npc.mood.boredom = get<number>('mood.boredom.resetTo');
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
