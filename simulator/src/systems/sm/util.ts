import type { TuningService } from '../../tuning/tuning-service.js';

/**
 * 状态机端口的通用小工具。业务可调值不在此（都在 tuning）。
 * 移植自 sim-lab `engine/util.ts`，并补一个严格取值器 `req`。
 */

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export const SIM_MS_PER_MINUTE = 60_000;
export const SIM_MS_PER_HOUR = 3_600_000;

/** 模拟时间（unix 毫秒形态）→ 当天小时 0–23。 */
export function hourOfDay(simMs: number): number {
  return Math.floor((simMs / SIM_MS_PER_HOUR) % 24);
}

/**
 * 严格取 tuning 值：缺失即抛（对齐 sim-lab `get` 的早暴露语义，便于发现未迁移/拼错的键）。
 * simulator 的 `TuningService.get` 缺失返回 undefined，状态机端口一律经此包一层。
 */
export function req<T>(tuning: TuningService, path: string): T {
  const v = tuning.get<T>(path);
  if (v === undefined) throw new Error(`tuning 缺少键：${path}`);
  return v;
}
