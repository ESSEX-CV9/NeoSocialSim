import { readFileSync, readdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import type {
  VariableCard,
  VariableCardOverride,
  CharacterVariablesFile,
  ResolvedVariable,
  VariableDecay,
  VariableKind,
  VariableOrigin,
  VariableValueSource,
  PersonaBand,
} from '@socialsim/shared';
import { TRAIT_NAMES, SIGNAL_NAMES } from '@socialsim/shared';
import { logger } from '../logger.js';

/**
 * 变量注册表（设计 docs/m5-variable-cards.md §四/§八/§十）：取代旧 ParamRegistry。
 *
 * 读三层卡文件，按角色合成「变量视图」：
 *   全局出厂卡 global-config/variables/ → 适用于该角色的世界卡 worlds/<id>/variables/
 *   → 该角色的重写 npcs/<handle>/variables.json overrides → 她的私有卡 cards。
 * 引擎、上行桥、话术命中、预览统一从视图取卡（防三处口径漂移）。
 *
 * 合并语义：
 *  - 世界卡与全局卡同 key = 对出厂卡的世界级重写（字段级；kind/source 不可改）；
 *  - 角色重写字段级替换；话术档：文本卡按值合并、数值卡整组替换；
 *  - 私有卡与既有卡撞 key = 无效，警告并忽略（该用重写）。
 * 视图带缓存，文件变更（热载 watcher）调 invalidate() 整体失效。
 */

/** 引擎可跑的数值卡下限缺省。 */
const DEFAULT_RANGE: [number, number] = [0, 100];

function asPair(v: unknown): [number, number] | undefined {
  if (Array.isArray(v) && v.length === 2 && typeof v[0] === 'number' && typeof v[1] === 'number') return [v[0], v[1]];
  return undefined;
}

function parseDecay(v: unknown): VariableDecay | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const o = v as Record<string, unknown>;
  if (o.mode === 'linear' && typeof o.ratePerSimMin === 'number') return { mode: 'linear', ratePerSimMin: o.ratePerSimMin };
  if (o.mode === 'ease' && typeof o.ratePerSimMin === 'number') return { mode: 'ease', ratePerSimMin: o.ratePerSimMin };
  if (o.mode === 'builtin' && typeof o.dynamic === 'string') return { mode: 'builtin', dynamic: o.dynamic };
  if (o.mode === 'none') return { mode: 'none' };
  return undefined;
}

function parseBands(v: unknown): PersonaBand[] | undefined {
  if (!Array.isArray(v)) return undefined;
  return v.filter((b): b is PersonaBand => !!b && typeof b === 'object' && typeof (b as PersonaBand).behavior === 'string');
}

function parseValues(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const out = [...new Set(v.filter((x): x is string => typeof x === 'string' && !!x.trim()).map((x) => x.trim()))];
  return out.length ? out : undefined;
}

function parseSource(v: unknown): VariableValueSource {
  return v === 'profile' || v === 'relation' ? v : 'runtime';
}

/** 从原始 JSON 提取"文件里明确给了的字段"（重写与世界级重写共用的部分形态）。 */
function pickOverrideFields(raw: Record<string, unknown>): VariableCardOverride {
  const o: VariableCardOverride = {};
  if (typeof raw.displayName === 'string' && raw.displayName.trim()) o.displayName = raw.displayName.trim();
  const range = asPair(raw.range);
  if (range) o.range = range;
  const values = parseValues(raw.values);
  if (values) o.values = values;
  if (typeof raw.freeText === 'boolean') o.freeText = raw.freeText;
  if (typeof raw.baseline === 'number' || (typeof raw.baseline === 'string' && raw.baseline.trim()) || (raw.baseline && typeof raw.baseline === 'object')) {
    o.baseline = raw.baseline as NonNullable<VariableCard['baseline']>;
  }
  const decay = parseDecay(raw.decay);
  if (decay) o.decay = decay;
  if (typeof raw.formula === 'string' && raw.formula.trim()) o.formula = raw.formula.trim();
  if (typeof raw.llmAdjustable === 'boolean') o.llmAdjustable = raw.llmAdjustable;
  if (raw.amplitudeLadder && typeof raw.amplitudeLadder === 'object') o.amplitudeLadder = raw.amplitudeLadder as Record<string, number>;
  if (raw.stateAnchors && typeof raw.stateAnchors === 'object') o.stateAnchors = raw.stateAnchors as Record<string, number>;
  if (typeof raw.updateHint === 'string' && raw.updateHint.trim()) o.updateHint = raw.updateHint.trim();
  const bands = parseBands(raw.bands);
  if (bands) o.bands = bands;
  return o;
}

/** 文本卡的初始值规范化：baseline 合法取之，否则候选值第一个。 */
function normalizeEnumDefault(values: string[], baseline: unknown, freeText: boolean): string {
  const raw = typeof baseline === 'string' ? baseline.trim() : '';
  return raw && (freeText || values.includes(raw)) ? raw : values[0]!;
}

/** 把一份完整卡 JSON 解析成生效卡；非法返回 null（警告）。where 用于日志定位。 */
function parseCard(key: string, raw: Record<string, unknown>, origin: VariableOrigin, where: string): ResolvedVariable | null {
  const kind: VariableKind = raw.kind === 'derived' ? 'derived' : raw.kind === 'enum' ? 'enum' : 'cumulative';
  const source = parseSource(raw.source);
  const f = pickOverrideFields(raw);

  if (kind === 'enum') {
    if (!f.values) {
      logger.warn(`VariableRegistry: 文本卡 '${key}' 候选值为空，忽略（${where}）`);
      return null;
    }
    if (f.formula || f.decay || f.amplitudeLadder || f.stateAnchors) {
      logger.warn(`VariableRegistry: 文本卡 '${key}' 带数值专属字段，已忽略（${where}）`);
    }
    const freeText = f.freeText === true;
    return {
      key,
      displayName: f.displayName ?? key,
      kind,
      range: [0, 0],
      values: f.values,
      freeText,
      ...(f.baseline !== undefined ? { baseline: f.baseline } : {}),
      enumDefault: normalizeEnumDefault(f.values, f.baseline, freeText),
      decay: { mode: 'none' },
      llmAdjustable: source === 'runtime' && f.llmAdjustable === true,
      ...(f.updateHint ? { updateHint: f.updateHint } : {}),
      bands: f.bands ?? [],
      origin,
      source,
    };
  }

  const card: ResolvedVariable = {
    key,
    displayName: f.displayName ?? key,
    kind,
    range: f.range ?? DEFAULT_RANGE,
    ...(f.baseline !== undefined ? { baseline: f.baseline } : {}),
    decay: f.decay ?? { mode: 'none' },
    ...(f.formula ? { formula: f.formula } : {}),
    llmAdjustable: source === 'runtime' && f.llmAdjustable === true,
    ...(f.amplitudeLadder ? { amplitudeLadder: f.amplitudeLadder } : {}),
    ...(f.stateAnchors ? { stateAnchors: f.stateAnchors } : {}),
    ...(f.updateHint ? { updateHint: f.updateHint } : {}),
    bands: f.bands ?? [],
    origin,
    source,
  };
  // 派生卡不持久、不接受回写、值必须来自公式（runtime 派生卡缺公式恒为 0，警告）。
  if (kind === 'derived') {
    card.llmAdjustable = false;
    card.decay = { mode: 'none' };
    if (source === 'runtime' && !card.formula) {
      logger.warn(`VariableRegistry: 派生卡 '${key}' 缺 formula，将恒为 0（${where}）`);
    }
  }
  return card;
}

/** 话术档合并（§四）：文本卡按值合并（同值重写档替换、新值追加），数值卡整组替换。 */
function mergeBands(kind: VariableKind, base: PersonaBand[], over: PersonaBand[] | undefined): PersonaBand[] {
  if (!over) return base;
  if (kind !== 'enum') return over;
  const merged = base.map((b) => {
    const hit = over.find((o) => o.value !== undefined && o.value === b.value);
    return hit ?? b;
  });
  for (const o of over) {
    if (!merged.includes(o)) merged.push(o);
  }
  return merged;
}

/** 字段级重写：给了哪个字段用哪个，bands 按 mergeBands。kind/source 不可改。 */
function applyOverride(base: ResolvedVariable, over: VariableCardOverride, origin: VariableOrigin, where: string): ResolvedVariable {
  const out: ResolvedVariable = { ...base, origin };
  if (over.displayName !== undefined) out.displayName = over.displayName;
  if (over.range !== undefined && base.kind !== 'enum') out.range = over.range;
  if (over.freeText !== undefined && base.kind === 'enum') out.freeText = over.freeText;
  if (over.values !== undefined) {
    if (base.kind === 'enum') out.values = over.values;
    else logger.warn(`VariableRegistry: 数值卡 '${base.key}' 的重写带候选值，已忽略（${where}）`);
  }
  if (over.baseline !== undefined) out.baseline = over.baseline;
  if (over.decay !== undefined && base.kind === 'cumulative') {
    if (base.decay.mode === 'builtin') logger.warn(`VariableRegistry: '${base.key}' 的引擎专属动态不可重写，已忽略（${where}）`);
    else out.decay = over.decay;
  }
  if (over.formula !== undefined && base.kind !== 'enum') out.formula = over.formula;
  if (over.llmAdjustable !== undefined && base.source === 'runtime') out.llmAdjustable = over.llmAdjustable;
  if (over.amplitudeLadder !== undefined && base.kind === 'cumulative') out.amplitudeLadder = over.amplitudeLadder;
  if (over.stateAnchors !== undefined && base.kind === 'cumulative') out.stateAnchors = over.stateAnchors;
  if (over.updateHint !== undefined) out.updateHint = over.updateHint;
  out.bands = mergeBands(base.kind, base.bands, over.bands);
  if (base.kind === 'enum') {
    out.enumDefault = normalizeEnumDefault(out.values ?? [], out.baseline, out.freeText === true);
  }
  return out;
}

/** 某角色的变量视图：引擎/上行桥/话术命中/预览统一从这里取卡。 */
export class VariableView {
  private byKey = new Map<string, ResolvedVariable>();

  constructor(private cards: ResolvedVariable[]) {
    for (const c of cards) this.byKey.set(c.key, c);
    this.normalizeRefs();
  }

  /** 全部卡（含 profile/relation 来源，话术消费用）。 */
  list(): ResolvedVariable[] { return this.cards; }
  get(key: string): ResolvedVariable | undefined { return this.byKey.get(key); }
  has(key: string): boolean { return this.byKey.has(key); }
  names(): string[] { return this.cards.map((c) => c.key); }

  /** 引擎面：只有 runtime 来源的卡才进运行池（profile/relation 的值不归引擎管）。 */
  cumulative(): ResolvedVariable[] { return this.cards.filter((c) => c.source === 'runtime' && c.kind === 'cumulative'); }
  derived(): ResolvedVariable[] { return this.cards.filter((c) => c.source === 'runtime' && c.kind === 'derived'); }
  enums(): ResolvedVariable[] { return this.cards.filter((c) => c.source === 'runtime' && c.kind === 'enum'); }
  runtime(): ResolvedVariable[] { return this.cards.filter((c) => c.source === 'runtime'); }

  /**
   * 公式引用规范化：{显示名} → {稳定键}（兜手编文件写中文名；求值上下文只认稳定键）。
   * 别名表 = 本视图数值卡（键+显示名）+ 性格细项 + 计数信号；文本卡不进数值算式。
   */
  private normalizeRefs(): void {
    const alias = new Map<string, string>();
    for (const { key, zh } of [...TRAIT_NAMES, ...SIGNAL_NAMES]) { alias.set(key, key); alias.set(zh, key); }
    for (const c of this.cards) {
      if (c.kind === 'enum' || c.source !== 'runtime') continue;
      alias.set(c.key, c.key);
      alias.set(c.displayName, c.key);
    }
    const normalize = (expr: string): string =>
      expr.replace(/\{([^}]*)\}/g, (whole, t: string) => {
        const k = alias.get(t.trim());
        return k ? `{${k}}` : whole;
      });
    for (const c of this.cards) {
      if (c.formula) c.formula = normalize(c.formula);
      if (typeof c.baseline === 'string') c.baseline = normalize(c.baseline);
    }
  }
}

interface WorldLayer {
  /** 独立世界卡（key 不与全局撞）。 */
  cards: Map<string, ResolvedVariable>;
  /** 对全局出厂卡的世界级重写（同 key 文件）。 */
  overrides: Map<string, VariableCardOverride>;
}

function readJsonFile<T>(file: string): T | null {
  try {
    return JSON.parse(readFileSync(file, 'utf-8').replace(/^﻿/, '')) as T;
  } catch {
    return null;
  }
}

/** 读一个 variables/ 目录里的全部卡文件（跳过 _ 开头），返回 key → 原始 JSON。 */
function readCardDir(dir: string): Map<string, Record<string, unknown>> {
  const out = new Map<string, Record<string, unknown>>();
  if (!existsSync(dir)) return out;
  for (const f of readdirSync(dir)) {
    if (!f.endsWith('.json') || f.startsWith('_')) continue;
    const key = f.slice(0, -5);
    const raw = readJsonFile<Record<string, unknown>>(path.join(dir, f));
    if (!raw || typeof raw !== 'object') {
      logger.warn(`VariableRegistry: 卡文件不可解析，忽略：${path.join(dir, f)}`);
      continue;
    }
    if (typeof raw.key === 'string' && raw.key !== key) {
      logger.warn(`VariableRegistry: 卡文件 '${f}' 内 key='${raw.key}' 与文件名不一致，以文件名为准`);
    }
    out.set(key, raw);
  }
  return out;
}

export class VariableRegistry {
  private globalCards = new Map<string, ResolvedVariable>();
  private world: WorldLayer = { cards: new Map(), overrides: new Map() };
  private worldId: string | null = null;
  private viewCache = new Map<string, VariableView>();
  private npcFileCache = new Map<string, CharacterVariablesFile | null>();
  private worldExtraText = '';
  private globalExtraText = '';

  constructor(private dataDir: string) {}

  /** 按活动世界加载全局 + 世界两层卡（切世界与热载失效时调用）。 */
  load(worldId: string): void {
    this.worldId = worldId;
    this.globalCards = new Map();
    const globalDir = path.join(this.dataDir, 'global-config', 'variables');
    for (const [key, raw] of readCardDir(globalDir)) {
      const card = parseCard(key, raw, 'global', globalDir);
      if (card) this.globalCards.set(key, card);
    }
    this.world = { cards: new Map(), overrides: new Map() };
    const worldDir = path.join(this.dataDir, 'worlds', worldId, 'variables');
    for (const [key, raw] of readCardDir(worldDir)) {
      if (this.globalCards.has(key)) {
        // 同 key = 对出厂卡的世界级重写（字段级；appliesTo 对出厂卡无意义）。
        if (raw.appliesTo !== undefined) logger.warn(`VariableRegistry: 出厂卡 '${key}' 的世界级重写带 appliesTo，已忽略（出厂卡恒为全体）`);
        this.world.overrides.set(key, pickOverrideFields(raw));
      } else {
        const card = parseCard(key, raw, 'world', worldDir);
        if (card) {
          const applies = raw.appliesTo;
          if (Array.isArray(applies)) {
            (card as ResolvedVariable & { appliesTo?: string[] }).appliesTo = applies.filter((h): h is string => typeof h === 'string');
          }
          this.world.cards.set(key, card);
        }
      }
    }
    this.globalExtraText = readJsonFile<{ extra?: string }>(path.join(globalDir, '_extra.json'))?.extra ?? '';
    this.worldExtraText = readJsonFile<{ extra?: string }>(path.join(worldDir, '_extra.json'))?.extra ?? '';
    this.viewCache.clear();
    this.npcFileCache.clear();
  }

  /** 热载失效：卡文件或角色变量文件变更后调用，下次取视图现算。 */
  invalidate(): void {
    if (this.worldId) this.load(this.worldId);
  }

  /** 世界级补充说明（组装人设卡的 extra 块；世界层缺省回落全局层）。 */
  worldExtra(): string {
    return this.worldExtraText || this.globalExtraText;
  }

  /** 角色级补充说明（优先于世界级，与旧 persona-overrides 行为一致）。 */
  extraFor(handle: string): string {
    const file = this.npcFile(handle);
    return (file?.extra && file.extra.trim()) ? file.extra : this.worldExtra();
  }

  private npcFile(handle: string): CharacterVariablesFile | null {
    if (this.npcFileCache.has(handle)) return this.npcFileCache.get(handle)!;
    const file = this.worldId
      ? readJsonFile<CharacterVariablesFile>(path.join(this.dataDir, 'worlds', this.worldId, 'npcs', handle, 'variables.json'))
      : null;
    this.npcFileCache.set(handle, file);
    return file;
  }

  /** 某角色的变量视图（§四合成顺序），带缓存。 */
  viewFor(handle: string): VariableView {
    const cached = this.viewCache.get(handle);
    if (cached) return cached;

    const cards = new Map<string, ResolvedVariable>();
    // 1) 全局出厂卡（+ 世界级重写）
    for (const [key, card] of this.globalCards) {
      const worldOv = this.world.overrides.get(key);
      cards.set(key, worldOv ? applyOverride(card, worldOv, 'world', `world:${key}`) : { ...card });
    }
    // 2) 适用于她的世界卡（appliesTo 名单过滤）
    for (const [key, card] of this.world.cards) {
      const applies = (card as ResolvedVariable & { appliesTo?: string[] }).appliesTo;
      if (applies && !applies.includes(handle)) continue;
      cards.set(key, { ...card });
    }
    // 3) 她的重写 + 4) 私有卡
    const file = this.npcFile(handle);
    if (file?.overrides && typeof file.overrides === 'object') {
      for (const [key, over] of Object.entries(file.overrides)) {
        const base = cards.get(key);
        if (!base) {
          logger.warn(`VariableRegistry: 角色 ${handle} 重写了不存在/不适用的卡 '${key}'，已忽略`);
          continue;
        }
        cards.set(key, applyOverride(base, over ?? {}, 'override', `npc:${handle}`));
      }
    }
    if (file?.cards && typeof file.cards === 'object') {
      for (const [key, raw] of Object.entries(file.cards)) {
        if (cards.has(key)) {
          logger.warn(`VariableRegistry: 角色 ${handle} 的私有卡 '${key}' 与既有卡撞名，已忽略（该用重写）`);
          continue;
        }
        const card = parseCard(key, (raw ?? {}) as unknown as Record<string, unknown>, 'private', `npc:${handle}`);
        if (card) cards.set(key, card);
      }
    }

    const view = new VariableView([...cards.values()]);
    this.viewCache.set(handle, view);
    return view;
  }
}
