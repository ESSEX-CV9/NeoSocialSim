import type { TuningService } from '../tuning/tuning-service.js';

/**
 * 沙盒 tuning 取值封装：把注入的 `TuningService` 实例绑成模块级 `get` / `getOr` / `evalDerive`，
 * 使移植自 sim-lab 的各 system 里大量 `get('path')` 调用点无需改写。
 *
 * 全部沙盒可调值在 `defaults.json` 的 **`sandbox` 命名空间**下（与真实模式的 `pools`/`reaction` 等
 * 顶层键隔离，避免污染既有确定性系统）；本封装自动为每个 path 前缀 `sandbox.`。
 * NPC 性格派生（alignment→persona）走 simulator 的 `derivePersona` 读顶层 `alignment.derive`，不经本封装。
 *
 * 单一沙盒 runner / 进程，故用模块级单例持有当前 TuningService 实例。
 */

const PREFIX = 'sandbox.';
let svc: TuningService | null = null;

/** runner 加载世界后注入当前 TuningService（已 load 该世界）。 */
export function setSandboxTuning(s: TuningService): void {
  svc = s;
}

export interface DeriveRule {
  base: number;
  [coefficientKey: string]: number;
}

/** 按点路径取值（自动前缀 sandbox.）；缺失即抛（便于早暴露 tuning 键拼写错误）。 */
export function get<T>(path: string): T {
  const v = svc?.get<T>(PREFIX + path);
  if (v === undefined) throw new Error(`sandbox tuning 缺少键：${path}`);
  return v;
}

/** 带默认值取值。 */
export function getOr<T>(path: string, fallback: T): T {
  const v = svc?.get<T>(PREFIX + path);
  return v === undefined ? fallback : v;
}

/** 求派生公式（委托 TuningService.evalDerive，与 simulator 同语义）。 */
export function evalDerive(rule: DeriveRule, ctx: Record<string, number>): number {
  return svc ? svc.evalDerive(rule, ctx) : 0;
}
