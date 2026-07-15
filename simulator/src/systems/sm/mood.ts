import type { TuningService } from '../../tuning/tuning-service.js';
import type { Entity } from '../../ecs/types.js';
import { MOOD_DIMS, type MoodDim } from '../../state/inner-state.js';
import { clampToRange } from '../../state/param-engine.js';
import { req } from './util.js';

/**
 * 情绪专属辅助：引擎事件瞬时增减（被赞/被怼…）、一次性精力开销、发帖清无聊、精力阈值/开销读取。
 *
 * 注意：情绪各维的「基线 / 自衰减 / energy·boredom 专属动态」已随通用参数引擎迁出
 * （见 state/param-engine.ts、参数注册表 data/global-config/params.json）。本文件只留与情绪语义强绑、
 * 不属于通用参数演化的部分：事件 delta（由 tuning.events 驱动）与精力阈值/开销（状态机调度读）。
 */

interface EnergyCfg {
  composeCost: number;
  replyCost: number;
  tiredThreshold: number;
  wakeThreshold: number;
}

/** 一次性精力开销（发帖 / 回复等动作触发）。 */
export function spendEnergy(entity: Entity, amount: number): void {
  entity.mood.energy = Math.max(0, (entity.mood.energy ?? 0) - amount);
}

/** 发帖后把无聊清到 resetTo。 */
export function resetBoredom(entity: Entity, tuning: TuningService): void {
  entity.mood.boredom = req<number>(tuning, 'mood.boredom.resetTo');
}

export function energyThresholds(tuning: TuningService): { tired: number; wake: number } {
  const dyn = req<EnergyCfg>(tuning, 'mood.energy');
  return { tired: dyn.tiredThreshold, wake: dyn.wakeThreshold };
}

export function energyCosts(tuning: TuningService): { compose: number; reply: number } {
  const dyn = req<EnergyCfg>(tuning, 'mood.energy');
  return { compose: dyn.composeCost, reply: dyn.replyCost };
}

/**
 * 应用一个引擎事件到参数池（valence 类按 insecurity 放大）。范围夹取走该角色的变量视图。
 * simNow 给了才记值变化流水（hand='event'，docs/m5-variable-cards.md §六）。
 */
export function applyMoodEvent(entity: Entity, eventKey: string, tuning: TuningService, simNow?: number): void {
  const table = req<Record<string, Partial<Record<MoodDim, number>>>>(tuning, 'events');
  const deltas = table[eventKey];
  if (!deltas) return;
  const insecMult = req<number>(tuning, 'mood.insecurityValenceMult');
  const view = tuning.viewFor(entity.profile.handle);
  for (const dim of MOOD_DIMS) {
    const d = deltas[dim];
    if (d === undefined) continue;
    const scaled = dim === 'valence' ? d * (1 + entity.profile.persona.insecurity * insecMult) : d;
    const before = entity.mood[dim] ?? 0;
    const next = before + scaled;
    const meta = view.get(dim);
    const after = meta ? clampToRange(meta, next) : next;
    entity.mood[dim] = after;
    if (simNow !== undefined && after !== before) {
      entity.varLog.push({ atSim: simNow, hand: 'event', key: dim, before, after, note: eventKey });
    }
  }
}
