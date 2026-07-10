import type { TuningService } from '../../tuning/tuning-service.js';
import type { Entity } from '../../ecs/types.js';
import type { Edge, Sentiment } from '../../state/inner-state.js';
import { clamp, req } from './util.js';

/**
 * RelationshipSystem（Layer 5）：稀疏关系映射，互动累积好感(affinity)与显著度(salience)。
 * 仅交互过的人入表（惰性建边）；salience 随时间衰减、互动刷新。系数取自 tuning.relationship。
 * 忠实移植自 sim-lab `systems/relationship-system.ts`，关系键改 string userId。
 */

export function getOrCreateEdge(entity: Entity, otherId: string, simTime: number): Edge {
  let e = entity.relationships.get(otherId);
  if (!e) {
    e = { affinity: 0, salience: 0, lastInteractedAt: simTime };
    entity.relationships.set(otherId, e);
  }
  return e;
}

type ImpactKind = 'liked' | 'reposted' | 'replied_friendly' | 'replied_neutral' | 'replied_hostile';

function impactKey(kind: 'liked' | 'replied' | 'reposted', sentiment?: Sentiment): ImpactKind {
  if (kind === 'liked') return 'liked';
  if (kind === 'reposted') return 'reposted';
  return sentiment === 'friendly'
    ? 'replied_friendly'
    : sentiment === 'hostile'
      ? 'replied_hostile'
      : 'replied_neutral';
}

/** 记一次「entity 收到来自 otherId 的互动」对关系的影响。 */
export function applyInteraction(
  entity: Entity,
  otherId: string,
  kind: 'liked' | 'replied' | 'reposted',
  simTime: number,
  tuning: TuningService,
  sentiment?: Sentiment,
): void {
  const impact = req<Record<ImpactKind, { affinity: number; salience: number }>>(
    tuning,
    'relationship.interactionImpact',
  )[impactKey(kind, sentiment)];
  const [lo, hi] = req<[number, number]>(tuning, 'relationship.clampAffinity');
  const e = getOrCreateEdge(entity, otherId, simTime);
  e.affinity = clamp(e.affinity + impact.affinity, lo, hi);
  e.salience = clamp(e.salience + impact.salience, 0, 1);
  e.lastInteractedAt = simTime;
}

/** 每 tick：所有关系边 salience 按 sim 时间衰减。 */
export function decaySalience(entity: Entity, simHours: number, tuning: TuningService): void {
  const rate = req<number>(tuning, 'relationship.salienceDecayPerHour');
  for (const e of entity.relationships.values()) {
    e.salience = Math.max(0, e.salience - rate * simHours);
  }
}

export function affinityTo(entity: Entity, otherId: string): number {
  return entity.relationships.get(otherId)?.affinity ?? 0;
}

/**
 * 关系拉动（重分配而非加量）：路人（无交情）回复打折到 strangerBase，老朋友/老对头按熟悉度+好感
 * 绝对值往上拉。让回复往有恩怨的固定几对人身上集中、冷漠关系少搭理，总量不膨胀。
 */
export function relationshipPull(entity: Entity, otherId: string, tuning: TuningService): number {
  const cfg = req<{ strangerBase: number; salienceWeight: number; affinityAbsWeight: number; max: number }>(
    tuning,
    'reaction.relationshipPull',
  );
  const e = entity.relationships.get(otherId);
  if (!e) return cfg.strangerBase;
  const pull = cfg.strangerBase + e.salience * cfg.salienceWeight + (Math.abs(e.affinity) / 100) * cfg.affinityAbsWeight;
  return Math.min(cfg.max, pull);
}
