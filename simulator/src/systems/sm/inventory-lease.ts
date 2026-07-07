import type { InventoryStance } from '@socialsim/shared';
import type { NpcStateStore } from '../../state/npc-state-store.js';
import type { TuningService } from '../../tuning/tuning-service.js';
import { req } from './util.js';

/**
 * 氛围号内容领取助手（级联氛围补位与折叠回复共用）：无 Entity、不做情绪记账，
 * 只按 话题×立场×语言 领一条库存回复文本并记复用闸。库存无货返回 null（氛围号宁缺毋滥，不吃模板兜底）。
 */

/** 领一条氛围号用的库存回复（同 inventory-content-source.renderReply 的领取，但无 Entity）。 */
export function leaseInventoryReplyText(
  store: NpcStateStore,
  tuning: TuningService,
  topicName: string,
  stance: InventoryStance,
  lang: string,
  simNow: number,
  rng: () => number,
): string | null {
  const reuseMs = req<number>(tuning, 'inventory.reuseIntervalSimMin') * 60_000;
  const maxUses = req<number>(tuning, 'inventory.maxUses');
  const stances: InventoryStance[] = stance === 'earnest' ? ['earnest', 'neutral'] : [stance];
  const leasable = store.listLeasableInventory(topicName, 'reply', stances, simNow, reuseMs, lang);
  const exact = leasable.filter((i) => i.stance === stance);
  const item = pick(exact, rng) ?? pick(leasable, rng);
  if (!item) return null;
  store.markInventoryUse(item.id, simNow, maxUses);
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
