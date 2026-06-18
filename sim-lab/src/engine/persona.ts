import type { NpcProfile, PersonaTraits } from '@socialsim/shared';
import { evalDerive, get, type DeriveRule } from './tuning';

/**
 * Layer 1 → Layer 2：由 alignment 双轴派生 8 维 persona（性格细项），作者可在 personaOverrides 覆盖单项。
 * 派生公式取自 tuning.alignment.derive（同 simulator）。
 */

const TRAIT_KEYS: readonly (keyof PersonaTraits)[] = [
  'combativeness',
  'partisanship',
  'chaosSeeking',
  'slangDensity',
  'egoSize',
  'insecurity',
  'socialNeed',
  'attentionSpan',
];

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function derivePersona(profile: NpcProfile): PersonaTraits {
  const rules = get<Record<string, DeriveRule>>('alignment.derive');
  const ctx = { lawfulness: profile.alignment.lawfulness, morality: profile.alignment.morality };
  const out = {} as PersonaTraits;
  for (const key of TRAIT_KEYS) {
    const rule = rules[key];
    const raw = rule ? evalDerive(rule, ctx) : 0;
    // slangDensity 是 0–1，其余 0–100。
    out[key] = key === 'slangDensity' ? clamp(raw, 0, 1) : clamp(raw, 0, 100);
  }
  const ov = profile.personaOverrides;
  if (ov) {
    for (const key of TRAIT_KEYS) {
      const v = ov[key];
      if (typeof v === 'number') out[key] = key === 'slangDensity' ? clamp(v, 0, 1) : clamp(v, 0, 100);
    }
  }
  return out;
}
