import { get } from '../tuning';
import { clamp, SIM_MS_PER_HOUR } from '../util';
import type { Edge, NpcRuntime, Sentiment } from '../types';

/**
 * RelationshipSystem（Layer 5）：稀疏关系映射，互动累积好感(affinity)与显著度(salience)。
 * 仅交互过的人入表（惰性建边）；salience 随时间衰减、互动刷新。系数取自 tuning.relationship。
 */

export function getOrCreateEdge(npc: NpcRuntime, otherId: number, simTime: number): Edge {
  let e = npc.relationships.get(otherId);
  if (!e) {
    e = { affinity: 0, salience: 0, lastInteractedAt: simTime };
    npc.relationships.set(otherId, e);
  }
  return e;
}

type ImpactKind = 'liked' | 'replied_friendly' | 'replied_neutral' | 'replied_hostile';

function impactKey(kind: 'liked' | 'replied', sentiment?: Sentiment): ImpactKind {
  if (kind === 'liked') return 'liked';
  return sentiment === 'friendly'
    ? 'replied_friendly'
    : sentiment === 'hostile'
      ? 'replied_hostile'
      : 'replied_neutral';
}

/** 记一次「npc 收到来自 otherId 的互动」对关系的影响。 */
export function applyInteraction(
  npc: NpcRuntime,
  otherId: number,
  kind: 'liked' | 'replied',
  simTime: number,
  sentiment?: Sentiment,
): void {
  const impact = get<Record<ImpactKind, { affinity: number; salience: number }>>(
    'relationship.interactionImpact',
  )[impactKey(kind, sentiment)];
  const [lo, hi] = get<[number, number]>('relationship.clampAffinity');
  const e = getOrCreateEdge(npc, otherId, simTime);
  e.affinity = clamp(e.affinity + impact.affinity, lo, hi);
  e.salience = clamp(e.salience + impact.salience, 0, 1);
  e.lastInteractedAt = simTime;
}

/** 每 tick：所有关系边 salience 按 sim 时间衰减。 */
export function decaySalience(npc: NpcRuntime, simHours: number): void {
  const rate = get<number>('relationship.salienceDecayPerHour');
  for (const e of npc.relationships.values()) {
    e.salience = Math.max(0, e.salience - rate * simHours);
  }
}

export function affinityTo(npc: NpcRuntime, otherId: number): number {
  return npc.relationships.get(otherId)?.affinity ?? 0;
}

export { SIM_MS_PER_HOUR };
