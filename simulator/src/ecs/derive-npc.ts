import type { NpcProfile, PersonaTraits } from '@socialsim/shared';
import type { TuningService } from '../tuning/tuning-service.js';
import type { BehaviorComponent } from './types.js';

/**
 * NPC 派生链（见 docs/m5-npc-model.md）：alignment → 性格细项 → 行为参数；chronotype → 活跃曲线。
 * 全部系数取自 TuningService（tuning.alignment.derive / tuning.npc.derive / tuning.npc.chronotypeCurves），
 * 不在此写死。作者可在 personaOverrides / behaviorOverrides / activeHours 覆盖派生结果。
 */

/** 性格细项派生顺序：egoSize 必须在 insecurity 之前（后者依赖前者）。 */
const TRAIT_ORDER: (keyof PersonaTraits)[] = [
  'combativeness', 'partisanship', 'chaosSeeking', 'slangDensity',
  'egoSize', 'insecurity', 'socialNeed', 'attentionSpan',
];

/** 性格细项上限（下限均 0）；下行桥预览滑块范围复用，属模型结构定义而非可调值。 */
export const TRAIT_MAX: Record<keyof PersonaTraits, number> = {
  combativeness: 100, partisanship: 100, chaosSeeking: 100, slangDensity: 1,
  egoSize: 100, insecurity: 100, socialNeed: 100, attentionSpan: 100,
};

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function derivePersona(profile: NpcProfile, tuning: TuningService): PersonaTraits {
  const ctx: Record<string, number> = {
    lawfulness: profile.alignment.lawfulness,
    morality: profile.alignment.morality,
  };
  for (const trait of TRAIT_ORDER) {
    const rule = tuning.get<Record<string, number>>(`alignment.derive.${trait}`);
    let v = clamp(tuning.evalDerive(rule, ctx), 0, TRAIT_MAX[trait]);
    const ov = profile.personaOverrides?.[trait];
    if (typeof ov === 'number') v = clamp(ov, 0, TRAIT_MAX[trait]);
    ctx[trait] = v;
  }
  return {
    combativeness: ctx.combativeness!, partisanship: ctx.partisanship!, chaosSeeking: ctx.chaosSeeking!,
    slangDensity: ctx.slangDensity!, egoSize: ctx.egoSize!, insecurity: ctx.insecurity!,
    socialNeed: ctx.socialNeed!, attentionSpan: ctx.attentionSpan!,
  };
}

export function deriveBehavior(persona: PersonaTraits, profile: NpcProfile, tuning: TuningService): BehaviorComponent {
  const ctx = persona as unknown as Record<string, number>;
  const ov = profile.behaviorOverrides;
  const pick = (param: string, lo: number, hi: number, override?: number): number => {
    if (typeof override === 'number') return clamp(override, lo, hi);
    return clamp(tuning.evalDerive(tuning.get<Record<string, number>>(`npc.derive.${param}`), ctx), lo, hi);
  };
  return {
    postsPerActiveDay: pick('postsPerActiveDay', 0, 50, ov?.postsPerActiveDay),
    postRealizeProb: pick('postRealizeProb', 0, 1, ov?.postRealizeProb),
    reactLike: pick('reactLike', 0, 1, ov?.reactLike),
    reactRepost: pick('reactRepost', 0, 1, ov?.reactRepost),
    reactReply: pick('reactReply', 0, 1, ov?.reactReply),
    stanceTolerance: pick('stanceTolerance', 0, 1, ov?.stanceTolerance),
  };
}

export function deriveActiveHours(profile: NpcProfile, tuning: TuningService): number[] {
  if (Array.isArray(profile.activeHours) && profile.activeHours.length === 24) {
    return profile.activeHours.map((v) => clamp(Number(v) || 0, 0, 1));
  }
  const curve = tuning.get<number[]>(`npc.chronotypeCurves.${profile.chronotype}`);
  if (Array.isArray(curve) && curve.length === 24) return curve.map((v) => clamp(Number(v) || 0, 0, 1));
  return new Array(24).fill(1);
}
