import type { PersonaTraits } from '@socialsim/shared';
import type { TuningService } from '../../tuning/tuning-service.js';
import type { Entity } from '../../ecs/types.js';
import { MOOD_DIMS, type Mood, type MoodDim } from '../../state/inner-state.js';
import { clamp, req } from './util.js';

/**
 * MoodSystem（Layer 4）：情绪五维。baseline 由 persona 派生；每 tick 向 baseline 线性回归；
 * 引擎事件（被赞/被怼/撕赢撕输…）瞬时增减。全部系数取自 tuning.mood / tuning.events。
 * 忠实移植自 sim-lab `systems/mood-system.ts`，改为操作 simulator 的 Entity（persona 在 entity.profile.persona）。
 */

function clampRanges(tuning: TuningService): Record<MoodDim, [number, number]> {
  return req<Record<MoodDim, [number, number]>>(tuning, 'mood.clamp');
}

/** 由 persona 派生 mood 各维 baseline。 */
export function moodBaseline(persona: PersonaTraits, tuning: TuningService): Mood {
  const rules = req<Record<MoodDim, Record<string, number>>>(tuning, 'mood.baseline');
  const ctx = persona as unknown as Record<string, number>;
  const ranges = clampRanges(tuning);
  const out = {} as Mood;
  for (const dim of MOOD_DIMS) {
    const r = ranges[dim];
    out[dim] = clamp(tuning.evalDerive(rules[dim], ctx), r[0], r[1]);
  }
  return out;
}

/** 初始 mood = baseline。 */
export function initMood(persona: PersonaTraits, tuning: TuningService): Mood {
  return moodBaseline(persona, tuning);
}

/** 每 tick：mood 向 baseline 线性回归 simMinutes 分钟的量。energy/boredom 除外（各自动态接管）。 */
export function decayMood(entity: Entity, simMinutes: number, tuning: TuningService): void {
  const base = moodBaseline(entity.profile.persona, tuning);
  const rates = req<Record<MoodDim, number>>(tuning, 'mood.decayPerSimMinute');
  const confEase = req<number>(tuning, 'mood.confidenceEasePerMin');
  const mood = entity.mood;
  for (const dim of MOOD_DIMS) {
    if (dim === 'energy' || dim === 'boredom') continue;
    const cur = mood[dim];
    const target = base[dim];
    // 自信用指数缓动向基础自信(egoSize)靠拢：状态好/差持续一段再慢慢飘回，更像"这阵子状态"。
    if (dim === 'confidence') {
      mood.confidence = cur + (target - cur) * Math.min(1, confEase * simMinutes);
      continue;
    }
    // 其余维度线性回归。
    const step = rates[dim] * simMinutes;
    if (cur > target) mood[dim] = Math.max(target, cur - step);
    else if (cur < target) mood[dim] = Math.min(target, cur + step);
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
export function applyEnergyDynamics(entity: Entity, simMinutes: number, tuning: TuningService): void {
  const dyn = req<EnergyDyn>(tuning, 'mood.energy');
  const cost = dyn.costPerMin[entity.activity.state];
  if (cost !== undefined) {
    entity.mood.energy = Math.max(0, entity.mood.energy - cost * simMinutes);
  } else {
    const cap = moodBaseline(entity.profile.persona, tuning).energy;
    entity.mood.energy = Math.min(cap, entity.mood.energy + dyn.restRegenPerMin * simMinutes);
  }
}

/** 一次性精力开销（发帖 / 回复等动作触发）。 */
export function spendEnergy(entity: Entity, amount: number): void {
  entity.mood.energy = Math.max(0, entity.mood.energy - amount);
}

export function energyThresholds(tuning: TuningService): { tired: number; wake: number } {
  const dyn = req<EnergyDyn>(tuning, 'mood.energy');
  return { tired: dyn.tiredThreshold, wake: dyn.wakeThreshold };
}

export function energyCosts(tuning: TuningService): { compose: number; reply: number } {
  const dyn = req<EnergyDyn>(tuning, 'mood.energy');
  return { compose: dyn.composeCost, reply: dyn.replyCost };
}

/** 无聊动态：在线时随时间涨（耐心高涨得慢），上限 100。Offline 不涨。 */
export function applyBoredomDynamics(entity: Entity, simMinutes: number, tuning: TuningService): void {
  if (entity.activity.state === 'Offline') return;
  const dyn = req<{ gainPerMin: number; attentionSpanDamp: number }>(tuning, 'mood.boredom');
  const damp = Math.max(0, 1 - entity.profile.persona.attentionSpan * dyn.attentionSpanDamp);
  entity.mood.boredom = Math.min(100, entity.mood.boredom + dyn.gainPerMin * damp * simMinutes);
}

/** 发帖后把无聊清到 resetTo。 */
export function resetBoredom(entity: Entity, tuning: TuningService): void {
  entity.mood.boredom = req<number>(tuning, 'mood.boredom.resetTo');
}

/** 应用一个引擎事件到 mood（valence 类按 insecurity 放大）。 */
export function applyMoodEvent(entity: Entity, eventKey: string, tuning: TuningService): void {
  const table = req<Record<string, Partial<Record<MoodDim, number>>>>(tuning, 'events');
  const deltas = table[eventKey];
  if (!deltas) return;
  const ranges = clampRanges(tuning);
  const insecMult = req<number>(tuning, 'mood.insecurityValenceMult');
  for (const dim of MOOD_DIMS) {
    const d = deltas[dim];
    if (d === undefined) continue;
    const scaled = dim === 'valence' ? d * (1 + entity.profile.persona.insecurity * insecMult) : d;
    const r = ranges[dim];
    entity.mood[dim] = clamp(entity.mood[dim] + scaled, r[0], r[1]);
  }
}
