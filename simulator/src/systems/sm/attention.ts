import type { TuningService } from '../../tuning/tuning-service.js';
import { req } from './util.js';

/**
 * 注意力档位（设计 m5-content-production.md §5.1/§5.4）：一条顶层帖发出时，用三个信号确定性地
 * 判它的「热度档」——发帖号身份（drivingMode）、话题热度、有没有真人来过。档位决定级联给它配
 * 几条回复（见 cascade.ts / cascade-scheduler.ts）。纯算术、零 LLM。
 *
 * 规则（全部阈值/映射在 tuning `attention.*`）：
 *  ① 打包热帖串根 或 真人已把它升过档 → high（短路）。
 *  ② 基础档 = tierByDrivingMode[drivingMode]（主角/核心号 high、氛围/纯模拟号 low）。
 *  ③ 话题热度只能把基础档「往上抬」、且抬不过 heatBumpCap（默认 mid）——high 只留给核心号与打包串。
 *     暖档(≥warm)抬到 mid、热档(≥hot)抬到 heatBumpCap；只升不降（base=high 不受热度影响）。
 * 复现 §5.4 锚点：氛围号(low) + 长青话题(heat=evergreenHeat=warm) → mid。
 */
export type AttentionTier = 'high' | 'mid' | 'low';

/** 档位从低到高，供比较/取更高档。 */
export const TIER_ORDER: readonly AttentionTier[] = ['low', 'mid', 'high'];

export function tierRank(t: AttentionTier): number {
  return TIER_ORDER.indexOf(t);
}

export interface TierInput {
  /** 发帖号的驱动模式；"只有皮"的纯氛围号传 'ambient'。 */
  drivingMode: string;
  /** 话题热度 0..1（= max(话题注册表 heat, birthSceneHeat)）。 */
  topicHeat: number;
  /** 打包热帖串的根楼（package-publisher 产出）→ 保留高档。 */
  packaged?: boolean;
  /** 真人已把它升过档（§5.2）→ 直接高档。 */
  humanUpTiered?: boolean;
}

export function classifyTier(input: TierInput, tuning: TuningService): AttentionTier {
  if (input.packaged || input.humanUpTiered) return 'high';

  const byMode = req<Record<string, AttentionTier>>(tuning, 'attention.tierByDrivingMode');
  let tier: AttentionTier = byMode[input.drivingMode] ?? 'low';

  // 话题热度只往上抬、封顶不过 heatBumpCap。
  const argued = heatArguesFor(input.topicHeat, tuning);
  if (argued && tierRank(argued) > tierRank(tier)) tier = argued;
  return tier;
}

/** 话题热度主张的档位（暖→mid、热→heatBumpCap）；不够暖返回 null（不主张）。 */
function heatArguesFor(heat: number, tuning: TuningService): AttentionTier | null {
  const { warm, hot } = req<{ warm: number; hot: number }>(tuning, 'attention.heatTierThresholds');
  const cap = req<AttentionTier>(tuning, 'attention.heatBumpCap');
  if (heat >= hot) return cap;
  if (heat >= warm) {
    // 暖档抬到 mid，但绝不越过作者设的 cap（cap=low 时不抬）。
    return tierRank('mid') <= tierRank(cap) ? 'mid' : cap;
  }
  return null;
}
