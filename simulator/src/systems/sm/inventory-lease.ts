import type { InventoryStance } from '@socialsim/shared';
import type { NpcStateStore } from '../../state/npc-state-store.js';
import type { TuningService } from '../../tuning/tuning-service.js';
import { req } from './util.js';

/**
 * 氛围号内容领取助手（级联氛围补位与折叠回复共用）：无 Entity、不做情绪记账，
 * 只按 话题×立场×语言 领一条库存回复文本并记复用闸。库存无货返回 null（氛围号宁缺毋滥，不吃模板兜底）。
 */

/** 领一条氛围号用的库存回复（旧回复库存的消耗尾巴：v2 回复不再生产，存量领完即枯——现写批见切片 D）。 */
export function leaseInventoryReplyText(
  store: NpcStateStore,
  tuning: TuningService,
  topicName: string,
  stance: InventoryStance,
  lang: string,
  simNow: number,
  rng: () => number,
): string | null {
  const stances: InventoryStance[] = stance === 'earnest' ? ['earnest', 'neutral'] : [stance];
  const leasable = store.listLeasableInventory(topicName, 'reply', stances, lang);
  const exact = leasable.filter((i) => i.stance === stance);
  const item = pick(exact, rng) ?? pick(leasable, rng);
  if (!item) return null;
  store.consumeInventory(item.id, simNow);
  return item.text;
}

/** 氛围号是白纸路人，立场按库存 stanceMix 权重抽（防翻脸/冷却由名册 lease 兜）。 */
export function pickAmbientStance(tuning: TuningService, rng: () => number): InventoryStance {
  const mix = req<Record<string, number>>(tuning, 'inventory.stanceMix');
  const entries = Object.entries(mix) as Array<[InventoryStance, number]>;
  const total = entries.reduce((s, [, w]) => s + w, 0);
  let x = rng() * total;
  for (const [s, w] of entries) {
    x -= w;
    if (x <= 0) return s;
  }
  return 'neutral';
}

function pick<T>(arr: T[], rng: () => number): T | undefined {
  return arr.length ? arr[Math.floor(rng() * arr.length)] : undefined;
}
