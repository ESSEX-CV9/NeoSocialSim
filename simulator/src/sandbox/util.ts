/** 沙盒通用小工具：钳制、模拟时间换算。业务可调值不在此（都在 tuning）。 */

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export const SIM_MS_PER_MINUTE = 60_000;
export const SIM_MS_PER_HOUR = 3_600_000;

/** 模拟时间（unix 毫秒形态）→ 当天小时 0–23。 */
export function hourOfDay(simMs: number): number {
  return Math.floor((simMs / SIM_MS_PER_HOUR) % 24);
}

export function simMinutesBetween(aMs: number, bMs: number): number {
  return (bMs - aMs) / SIM_MS_PER_MINUTE;
}

/** 字符串 → 32 位种子（per-NPC / per-post RNG 流，复现用）。 */
export function hashSeed(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
