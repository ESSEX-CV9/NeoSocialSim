import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { logger } from '../logger.js';
import { ParamRegistry } from '../state/param-registry.js';

/**
 * Tuning 配置服务（最小子集，M5-X.0 的 1.0 步）。
 *
 * 配置范式（见 docs/m5-x-phase1-baseline.md）：模拟器用 dataDir **直读**世界文件夹的配置文件，
 * 社交站 server 不经手。全局默认 `data/global-config/defaults.json`（入 git）与世界级 override
 * `data/worlds/<id>/tuning.json` deep-merge，未覆盖项用默认。
 *
 * 本步只提供 `load(worldId)` + `get(path)`；完整 Tuning 层（evalDerive / reload / onChange /
 * 编辑器面板）留至状态机阶段。所有可调值经此读取，不在 .ts 写死字面量。
 */
export class TuningService {
  private merged: Record<string, unknown> = {};
  private loadedWorldId: string | null = null;
  private hasOverride = false;
  private paramReg = new ParamRegistry(undefined);

  constructor(private dataDir: string) {}

  /** 按活动世界加载并合并配置（切世界时调用）。同世界重复调用会重新读盘（拾取外部编辑）。 */
  load(worldId: string): void {
    const defaults = this.readJson(path.join(this.dataDir, 'global-config', 'defaults.json'));
    if (!defaults) {
      logger.warn('Tuning: global defaults 缺失或不可解析，使用空配置（取值将回退到调用方默认）');
    }
    const overridePath = path.join(this.dataDir, 'worlds', worldId, 'tuning.json');
    const override = this.readJson(overridePath);
    this.hasOverride = override !== null;
    this.merged = deepMerge(defaults ?? {}, override ?? {});
    this.loadedWorldId = worldId;
    logger.info(`Tuning loaded for world ${worldId} (世界 override: ${this.hasOverride ? '有' : '无'})`);
    this.loadParams(worldId);
  }

  /**
   * 加载通用参数注册表：全局 `global-config/params.json` + 世界级 `worlds/<id>/params.json` deep-merge。
   * 与 tuning 主树分开存（params 是参数元信息表，形态不同），但同走 dataDir 直读 + deep-merge 范式。
   */
  private loadParams(worldId: string): void {
    const globalParams = this.readJson(path.join(this.dataDir, 'global-config', 'params.json')) ?? {};
    const worldParams = this.readJson(path.join(this.dataDir, 'worlds', worldId, 'params.json')) ?? {};
    const merged = deepMerge(globalParams, worldParams);
    const params = (merged.params && typeof merged.params === 'object')
      ? (merged.params as Record<string, unknown>)
      : undefined;
    this.paramReg = new ParamRegistry(params);
  }

  /** 通用参数注册表（情绪五维 + 作者自定义）。供参数引擎与双向桥消费。 */
  params(): ParamRegistry {
    return this.paramReg;
  }

  /**
   * 按点路径取值，如 `get('pools.noveltyPenalty')` / `get('pools.alignmentMatchWeight.match')`。
   * 缺失返回 undefined，由调用方决定默认——调用方不得在 .ts 写死业务可调字面量。
   */
  get<T = unknown>(dotPath: string): T | undefined {
    let cur: unknown = this.merged;
    for (const seg of dotPath.split('.')) {
      if (cur == null || typeof cur !== 'object') return undefined;
      cur = (cur as Record<string, unknown>)[seg];
    }
    return cur as T | undefined;
  }

  /**
   * 求值一条派生规则：`结果 = base + Σ 系数 × 输入`。键名即输入名（如 `lawfulness` / `socialNeed`）；
   * 前缀 `abs` 的键取该输入的绝对值（如 `absMorality` 取 |morality|）。输入缺失则该项不计。
   * 用于 alignment → 性格细项、性格细项 → 行为参数 两段派生（见 docs/m5-npc-model.md）。
   */
  evalDerive(rule: Record<string, number> | undefined, ctx: Record<string, number>): number {
    if (!rule) return 0;
    let result = typeof rule.base === 'number' ? rule.base : 0;
    for (const [key, coef] of Object.entries(rule)) {
      if (key === 'base' || typeof coef !== 'number') continue;
      let varName = key;
      let useAbs = false;
      if (key.startsWith('abs') && key.length > 3) {
        varName = key.charAt(3).toLowerCase() + key.slice(4);
        useAbs = true;
      }
      const v = ctx[varName];
      if (typeof v === 'number') result += coef * (useAbs ? Math.abs(v) : v);
    }
    return result;
  }

  /** 当前已加载的世界 id（未加载为 null）。 */
  get worldId(): string | null {
    return this.loadedWorldId;
  }

  /** 数据根目录（直读世界文件夹配置用）。 */
  get root(): string {
    return this.dataDir;
  }

  private readJson(filePath: string): Record<string, unknown> | null {
    if (!existsSync(filePath)) return null;
    try {
      const raw = readFileSync(filePath, 'utf-8').replace(/^﻿/, '');
      const parsed = JSON.parse(raw) as unknown;
      return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
    } catch (err) {
      logger.error(`Tuning: 读取/解析失败 ${filePath}:`, err);
      return null;
    }
  }
}

/** 递归 deep-merge：对象逐键合并，数组与基本类型由 override 整体覆盖。 */
function deepMerge(
  base: Record<string, unknown>,
  override: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [k, ov] of Object.entries(override)) {
    const bv = out[k];
    if (isPlainObject(bv) && isPlainObject(ov)) {
      out[k] = deepMerge(bv, ov);
    } else {
      out[k] = ov;
    }
  }
  return out;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
