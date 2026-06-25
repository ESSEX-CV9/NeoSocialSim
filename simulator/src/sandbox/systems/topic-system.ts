import { get } from '../tuning.js';
import type { NpcRuntime } from '../types.js';

/**
 * 话题厌倦（TopicSaturation，对齐 m5-npc-state-machine.md「话题厌倦」）：
 * NPC 反复在时间线撞到同一场景(话题)会腻——对该话题的互动意愿逐步下降，超阈值时阴阳一句元吐槽。
 * 耐心高(attentionSpan)的人腻得慢。全部系数取自 tuning.topicSaturation。
 */

interface SatTuning {
  seenBump: number;
  seenDecayPerMinute: number;
  threshold: number;
  suppressionFactor: number;
  suppressionFloor: number;
  attentionSpanDamp: number;
  metaSnarkThreshold: number;
  metaSnarkProb: number;
}

/** 在时间线撞到某场景一次→该场景厌倦计数+seenBump。 */
export function noteSceneSeen(npc: NpcRuntime, scene: string, simTime: number): void {
  const t = get<SatTuning>('topicSaturation');
  const e = npc.sceneSeen.get(scene) ?? { count: 0, lastSeenAt: simTime };
  e.count += t.seenBump;
  e.lastSeenAt = simTime;
  npc.sceneSeen.set(scene, e);
}

/** 每 tick：厌倦计数随时间衰减（不再刷到就慢慢忘了腻）。 */
export function decaySceneSeen(npc: NpcRuntime, simMinutes: number): void {
  const dec = get<SatTuning>('topicSaturation').seenDecayPerMinute * simMinutes;
  for (const [scene, e] of npc.sceneSeen) {
    e.count -= dec;
    if (e.count <= 0) npc.sceneSeen.delete(scene);
  }
}

/** 某场景对该 NPC 的当前饱和度（0=不腻；越大越腻）。耐心高→饱和涨得慢。 */
function saturation(npc: NpcRuntime, scene: string | undefined): number {
  if (!scene) return 0;
  const t = get<SatTuning>('topicSaturation');
  const count = npc.sceneSeen.get(scene)?.count ?? 0;
  const patience = Math.max(0, 1 - npc.persona.attentionSpan * t.attentionSpanDamp);
  return Math.max(0, count - t.threshold) * patience;
}

/** 话题厌倦对该场景互动意愿的抑制倍率（1=不抑制，越腻越低，到 suppressionFloor 封底）。 */
export function topicSaturationMult(npc: NpcRuntime, scene: string | undefined): number {
  const t = get<SatTuning>('topicSaturation');
  const sat = saturation(npc, scene);
  return Math.max(t.suppressionFloor, 1 - sat * t.suppressionFactor);
}

/** 是否该对某场景发元吐槽（"这话题怎么还在刷"）：腻过阈值且掷中概率。返回该场景或 null。 */
export function pickMetaSnarkScene(npc: NpcRuntime, rng: () => number): string | null {
  const t = get<SatTuning>('topicSaturation');
  let worst: { scene: string; count: number } | null = null;
  for (const [scene, e] of npc.sceneSeen) {
    if (e.count >= t.metaSnarkThreshold && (!worst || e.count > worst.count)) worst = { scene, count: e.count };
  }
  if (!worst) return null;
  return rng() < t.metaSnarkProb ? worst.scene : null;
}
