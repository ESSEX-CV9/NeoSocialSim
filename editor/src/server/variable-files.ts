/**
 * 变量面板文件读写（编辑器后端直读写世界文件夹/全局配置，不经社交站、不经模拟器）。
 * 取代旧 param-files.ts（参数注册表）与 persona-files.ts 的 persona-prompt/overrides（话术）——
 * 定义与话术合成一张卡，一个模块管到底。设计 docs/m5-variable-cards.md §四/§八/§九。
 *
 * 文件落点（§八）：
 *  - 全局出厂卡  data/global-config/variables/<key>.json（入 git，仓库管理——面板【只读】不写它）；
 *  - 世界卡      data/worlds/<id>/variables/<key>.json（自建 + 对出厂卡的世界级重写=同 key 文件）；
 *  - 世界级补充  data/worlds/<id>/variables/_extra.json（{ extra }；下划线开头文件不当卡解析）；
 *  - 角色文件    data/worlds/<id>/npcs/<handle>/variables.json（CharacterVariablesFile：overrides + cards + extra）。
 *
 * 服务端落盘校验（三道闸的最后一道；校验语义与 simulator variable-registry.ts 口径一致）：
 *  - 稳定键 / 显示名合法标识符，且与其他卡（全局+世界）、性格细项、计数信号跨命名空间互不相撞（{x} 指代唯一）；
 *  - 文本档：候选值可空（空=开放文本）且不重复、初始值在候选集（自由填/空候选放宽）、不带数值专属字段；
 *  - 类型只认 cumulative/derived/enum；世界级重写不许改出厂卡的 kind/source；
 *  - 公式/字符串基线的 {引用}：只能引用性格细项/计数信号，或【适用范围覆盖本卡适用范围】的数值卡（文本卡不进算式）；
 *  - appliesTo 三形态（缺省/'all'/handle 名单）；名单里查无此人不报错（先写卡后建人合法）。
 * 所有写盘走原子写（.tmp + rename），读者永不看到半截文件。
 */
import { readFile, writeFile, readdir, mkdir, rename, unlink } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import type {
  VariableCard,
  VariableCardOverride,
  CharacterVariablesFile,
  VariableValueSource,
} from '@socialsim/shared';
import { TRAIT_NAMES, SIGNAL_NAMES, extractRefs } from '@socialsim/shared';

/** 卡文件的原始形态（语义解析归模拟器 variable-registry；编辑器只做落盘校验，不重定义语义）。 */
type RawCard = Record<string, unknown>;

/** 两层原始卡视图（校验时构造引用集与撞名表用）。 */
interface RawView {
  global: Record<string, RawCard>;
  world: Record<string, RawCard>;
}

/** 面板消费的两层卡 + 补充说明。 */
export interface VariablesView {
  global: Record<string, VariableCard>;
  world: Record<string, VariableCard>;
  extra: { global: string; world: string };
}

const IDENT_RE = /^[A-Za-z_一-龥][A-Za-z0-9_一-龥]*$/;

function globalDir(dataDir: string): string {
  return join(dataDir, 'global-config', 'variables');
}
function worldDir(dataDir: string, worldId: string): string {
  return join(dataDir, 'worlds', worldId, 'variables');
}
function worldCardPath(dataDir: string, worldId: string, key: string): string {
  return join(worldDir(dataDir, worldId), `${key}.json`);
}
function npcVariablesPath(dataDir: string, worldId: string, handle: string): string {
  return join(dataDir, 'worlds', worldId, 'npcs', handle, 'variables.json');
}

async function readJson<T>(path: string, fallback: T): Promise<T> {
  try {
    return JSON.parse((await readFile(path, 'utf-8')).replace(/^﻿/, '')) as T;
  } catch {
    return fallback;
  }
}

/** 原子写 JSON（无 BOM，给 Node 读）：先写 .tmp 再 rename 覆盖（同目录 rename 原子）。 */
async function atomicWriteJson(file: string, obj: unknown): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  await writeFile(tmp, JSON.stringify(obj, null, 2), 'utf-8');
  await rename(tmp, file);
}

/** 读一个 variables/ 目录里的全部卡文件（跳过 _ 开头），返回 key（=文件名）→ 原始 JSON。 */
async function readCardDir(dir: string): Promise<Record<string, RawCard>> {
  const out: Record<string, RawCard> = {};
  let files: string[] = [];
  try {
    files = await readdir(dir);
  } catch {
    return out; // 目录不存在 = 无卡
  }
  for (const f of files) {
    if (!f.endsWith('.json') || f.startsWith('_')) continue;
    const key = f.slice(0, -'.json'.length);
    const raw = await readJson<RawCard | null>(join(dir, f), null);
    if (raw && typeof raw === 'object') out[key] = raw;
  }
  return out;
}

async function readRawView(dataDir: string, worldId: string): Promise<RawView> {
  return {
    global: await readCardDir(globalDir(dataDir)),
    world: await readCardDir(worldDir(dataDir, worldId)),
  };
}

/** 读全局出厂卡 + 世界卡两层 + 两级补充说明（面板展示与来源标签）。 */
export async function readVariables(dataDir: string, worldId: string): Promise<VariablesView> {
  const raw = await readRawView(dataDir, worldId);
  const gExtra = await readJson<{ extra?: string }>(join(globalDir(dataDir), '_extra.json'), {});
  const wExtra = await readJson<{ extra?: string }>(join(worldDir(dataDir, worldId), '_extra.json'), {});
  return {
    global: raw.global as unknown as Record<string, VariableCard>,
    world: raw.world as unknown as Record<string, VariableCard>,
    extra: { global: gExtra.extra ?? '', world: wExtra.extra ?? '' },
  };
}

// ─── 校验小件（世界卡与角色文件共用） ───

function isNumericKind(k: unknown): boolean {
  return k === 'cumulative' || k === 'derived';
}
function normSource(s: unknown): VariableValueSource {
  return s === 'profile' || s === 'relation' ? s : 'runtime';
}

/** 卡的适用范围（校验前先过 validateAppliesTo，故这里视非法为全体）。 */
function appliesScope(raw: RawCard): { all: boolean; list: string[] } {
  const a = raw.appliesTo;
  if (a === undefined || a === 'all') return { all: true, list: [] };
  if (Array.isArray(a)) return { all: false, list: a.filter((h): h is string => typeof h === 'string') };
  return { all: true, list: [] };
}

/** R 的适用范围是否覆盖 X 的适用范围（'all' 覆盖一切；名单 R 覆盖名单 X 当且仅当 X ⊆ R）。 */
function scopeCovers(r: { all: boolean; list: string[] }, x: { all: boolean; list: string[] }): boolean {
  if (r.all) return true;
  if (x.all) return false;
  return x.list.every((h) => r.list.includes(h));
}

function displayNameOf(raw: RawCard): string {
  return typeof raw.displayName === 'string' ? raw.displayName.trim() : '';
}

function validateAppliesTo(raw: RawCard): void {
  const a = raw.appliesTo;
  if (a === undefined || a === 'all') return;
  if (Array.isArray(a) && a.every((h) => typeof h === 'string')) return;
  throw new Error('适用范围只能是「全部」或角色 handle 名单');
}

/** 撞名表：性格细项/计数信号 + 其他卡（全局+世界）的键与显示名，排除 selfKey（更新/世界级重写场景）。 */
function buildTaken(view: RawView, selfKey: string): Map<string, string> {
  const taken = new Map<string, string>();
  for (const { key: k, zh } of [...TRAIT_NAMES, ...SIGNAL_NAMES]) {
    if (k === selfKey) continue; // 本卡就是这张出厂细项卡（重写它）
    taken.set(k, `性格细项/计数信号「${zh}」`);
    taken.set(zh, `性格细项/计数信号「${zh}」`);
  }
  for (const [k, e] of [...Object.entries(view.global), ...Object.entries(view.world)]) {
    if (k === selfKey) continue;
    taken.set(k, `变量「${k}」`);
    const dn = displayNameOf(e);
    if (dn) taken.set(dn, `变量「${k}」`);
  }
  return taken;
}

/** 文本档校验：候选值可为空（空 = 开放文本，按自由填处理）、不重复、初始值在候选集（自由填/空候选放宽）、不带数值专属字段。 */
function validateEnum(raw: RawCard): void {
  const values = Array.isArray(raw.values)
    ? (raw.values as unknown[]).filter((v): v is string => typeof v === 'string' && !!v.trim()).map((v) => v.trim())
    : [];
  if (new Set(values).size !== values.length) throw new Error('文本型变量的候选值有重复');
  const freeText = raw.freeText === true || values.length === 0;
  const baseline = typeof raw.baseline === 'string' ? raw.baseline.trim() : '';
  if (baseline && !freeText && !values.includes(baseline)) throw new Error(`初始值「${baseline}」不在候选集里`);
  for (const [f, label] of [['formula', '公式'], ['decay', '自动变化'], ['amplitudeLadder', '幅度梯子'], ['stateAnchors', '状态档']] as const) {
    if (raw[f] !== undefined) throw new Error(`文本型变量不支持「${label}」（数值变量专属）`);
  }
}

/** 数值卡公式/基线 {引用} 校验（作用域版）：区分出「适用范围更窄」与「彻底未知」两类拒因。 */
function validateFormulaRefsScoped(raw: RawCard, inScope: Set<string>, allNumeric: Set<string>): void {
  for (const [field, label] of [['formula', '公式'], ['baseline', '基线']] as const) {
    const v = raw[field];
    if (typeof v !== 'string' || !v.trim()) continue;
    const { braced } = extractRefs(v);
    for (const t of braced) {
      if (inScope.has(t)) continue;
      if (allNumeric.has(t)) {
        throw new Error(`${label}引用了适用范围更窄的变量 {${t}}（其名单未覆盖本变量的适用范围，名单外的角色会算不出这条公式）`);
      }
      throw new Error(`${label}里有未知引用：{${t}}`);
    }
  }
}

/** 数值卡公式/基线 {引用} 校验（无作用域版，角色文件用：可见性由模拟器兜底）。 */
function validateFormulaRefsFlat(raw: RawCard, known: Set<string>, prefix?: string): void {
  for (const [field, label] of [['formula', '公式'], ['baseline', '基线']] as const) {
    const v = raw[field];
    if (typeof v !== 'string' || !v.trim()) continue;
    const { braced } = extractRefs(v);
    const unknownRefs = braced.filter((t) => !known.has(t));
    if (unknownRefs.length) {
      throw new Error(`${prefix ? prefix + '的' : ''}${label}里有未知引用：${unknownRefs.map((u) => `{${u}}`).join('、')}`);
    }
  }
}

/**
 * 世界卡校验（服务端最后一道闸，抛 Error 由路由转 400）。
 * view = 落盘前的两层原始卡视图（世界层可能已含 key = 更新/重写场景）。
 */
export function validateVariableCard(key: string, raw: RawCard, view: RawView): void {
  if (!IDENT_RE.test(key)) throw new Error(`稳定键「${key}」不是合法标识符（中英文/数字/下划线，不含空格与运算符字符）`);
  const dn = displayNameOf(raw);
  if (dn && !IDENT_RE.test(dn)) throw new Error(`显示名「${dn}」不是合法标识符`);

  const kind = raw.kind;
  if (kind !== 'cumulative' && kind !== 'derived' && kind !== 'enum') {
    throw new Error('类型只能是 数值累积（cumulative）/ 数值派生（derived）/ 文本档（enum）');
  }
  validateAppliesTo(raw);

  // 对出厂卡的世界级重写（同 key）：kind / source 不可改（比对全局层）。
  const g = view.global[key];
  if (g) {
    if (raw.kind !== undefined && raw.kind !== g.kind) throw new Error(`出厂卡「${key}」的世界级重写不许改类型`);
    if (raw.source !== undefined && normSource(raw.source) !== normSource(g.source)) throw new Error(`出厂卡「${key}」的世界级重写不许改值来源`);
  }

  // 跨命名空间唯一（排除自身）。
  const taken = buildTaken(view, key);
  const clashKey = taken.get(key);
  if (clashKey) throw new Error(`稳定键「${key}」与${clashKey}相撞（公式 {${key}} 会指代不明）`);
  if (dn) {
    const clashName = taken.get(dn);
    if (clashName) throw new Error(`显示名「${dn}」与${clashName}相撞（公式 {${dn}} 会指代不明）`);
  }

  if (kind === 'enum') { validateEnum(raw); return; }

  // 数值卡：公式/基线 {引用} 作用域校验。
  // 引用集基底 = 性格细项 + 计数信号 + 本卡自身。
  const inScope = new Set<string>();
  const allNumeric = new Set<string>();
  for (const { key: k, zh } of [...TRAIT_NAMES, ...SIGNAL_NAMES]) { inScope.add(k); inScope.add(zh); allNumeric.add(k); allNumeric.add(zh); }
  inScope.add(key); allNumeric.add(key);
  if (dn) { inScope.add(dn); allNumeric.add(dn); }

  const xScope = appliesScope(raw);
  for (const [k, e] of [...Object.entries(view.global), ...Object.entries(view.world)]) {
    if (k === key) continue;
    if (!isNumericKind(e.kind) || normSource(e.source) !== 'runtime') continue; // 文本卡与非 runtime 卡不进数值算式
    const edn = displayNameOf(e);
    allNumeric.add(k); if (edn) allNumeric.add(edn);
    if (scopeCovers(appliesScope(e), xScope)) { inScope.add(k); if (edn) inScope.add(edn); }
  }
  validateFormulaRefsScoped(raw, inScope, allNumeric);
}

/** 角色文件的公式引用集：性格细项 + 计数信号 + 全部数值 runtime 卡（全局+世界+本文件私有），无作用域过滤。 */
function knownRefsForNpc(file: CharacterVariablesFile, view: RawView): Set<string> {
  const known = new Set<string>();
  for (const { key: k, zh } of [...TRAIT_NAMES, ...SIGNAL_NAMES]) { known.add(k); known.add(zh); }
  for (const [k, e] of [...Object.entries(view.global), ...Object.entries(view.world)]) {
    if (!isNumericKind(e.kind) || normSource(e.source) !== 'runtime') continue;
    known.add(k);
    const edn = displayNameOf(e);
    if (edn) known.add(edn);
  }
  if (file.cards && typeof file.cards === 'object') {
    for (const [k, raw] of Object.entries(file.cards)) {
      const r = (raw ?? {}) as unknown as RawCard;
      if (!isNumericKind(r.kind) || normSource(r.source) !== 'runtime') continue;
      known.add(k);
      const dn = displayNameOf(r);
      if (dn) known.add(dn);
    }
  }
  return known;
}

/** 私有卡按完整卡校验（引用集为角色文件版；撞名只对性格细项/计数信号，与既有卡撞名归模拟器"该用重写"兜底）。 */
function validatePrivateCard(key: string, raw: RawCard, known: Set<string>): void {
  if (!IDENT_RE.test(key)) throw new Error(`私有卡稳定键「${key}」不是合法标识符`);
  const dn = displayNameOf(raw);
  if (dn && !IDENT_RE.test(dn)) throw new Error(`私有卡显示名「${dn}」不是合法标识符`);
  const kind = raw.kind;
  if (kind !== 'cumulative' && kind !== 'derived' && kind !== 'enum') {
    throw new Error(`私有卡「${key}」类型只能是 数值累积/数值派生/文本档`);
  }
  for (const { key: k, zh } of [...TRAIT_NAMES, ...SIGNAL_NAMES]) {
    if (k === key || zh === key) throw new Error(`私有卡稳定键「${key}」与性格细项/计数信号「${zh}」相撞`);
    if (dn && (k === dn || zh === dn)) throw new Error(`私有卡显示名「${dn}」与性格细项/计数信号「${zh}」相撞`);
  }
  if (kind === 'enum') { validateEnum(raw); return; }
  validateFormulaRefsFlat(raw, known, `私有卡「${key}」`);
}

/** 角色文件校验：overrides 值形态 + 私有卡完整校验（抛 Error 由路由转 400）。 */
export function validateNpcVariablesFile(_handle: string, file: CharacterVariablesFile, view: RawView): void {
  const known = knownRefsForNpc(file, view);
  if (file.overrides && typeof file.overrides === 'object') {
    for (const [k, ov] of Object.entries(file.overrides)) {
      if (!ov || typeof ov !== 'object') continue;
      const o = ov as RawCard;
      for (const banned of ['key', 'kind', 'appliesTo', 'source'] as const) {
        if (banned in o) throw new Error(`角色重写「${k}」不许带「${banned}」字段（重写只改内容，不改类型/作用域/键）`);
      }
      if (o.values !== undefined) {
        const values = Array.isArray(o.values)
          ? (o.values as unknown[]).filter((v): v is string => typeof v === 'string' && !!v.trim()).map((v) => v.trim())
          : [];
        if (new Set(values).size !== values.length) throw new Error(`角色重写「${k}」的候选值有重复`);
      }
      validateFormulaRefsFlat(o, known, `角色重写「${k}」`);
    }
  }
  if (file.cards && typeof file.cards === 'object') {
    for (const [k, raw] of Object.entries(file.cards)) {
      validatePrivateCard(k, (raw ?? {}) as unknown as RawCard, known);
    }
  }
}

// ─── 写盘（全部先校验后原子写；写完回读两层视图供面板刷新） ───

/** 写世界卡（自建或对出厂卡的世界级重写；同 key 与全局撞 = 重写，合法）。先过校验。 */
export async function writeWorldVariable(dataDir: string, worldId: string, key: string, card: VariableCard): Promise<VariablesView> {
  const view = await readRawView(dataDir, worldId);
  validateVariableCard(key, card as unknown as RawCard, view);
  const out: VariableCard = { ...card, key }; // 文件名即 key，回填保持一致
  await atomicWriteJson(worldCardPath(dataDir, worldId, key), out);
  return readVariables(dataDir, worldId);
}

/** 删世界卡（自建卡消失；对出厂卡的世界级重写被删即回落全局）。 */
export async function deleteWorldVariable(dataDir: string, worldId: string, key: string): Promise<VariablesView> {
  try {
    await unlink(worldCardPath(dataDir, worldId, key));
  } catch {
    /* 不存在即无事 */
  }
  return readVariables(dataDir, worldId);
}

/** 写世界级补充说明（variables/_extra.json）。 */
export async function writeVariablesExtra(dataDir: string, worldId: string, extra: string): Promise<{ extra: string }> {
  const text = typeof extra === 'string' ? extra : '';
  await atomicWriteJson(join(worldDir(dataDir, worldId), '_extra.json'), { extra: text });
  return { extra: text };
}

/** 读某角色的变量文件（overrides + cards + extra；无文件=空档）。 */
export async function readNpcVariables(dataDir: string, worldId: string, handle: string): Promise<CharacterVariablesFile> {
  const file = await readJson<CharacterVariablesFile>(npcVariablesPath(dataDir, worldId, handle), {});
  return {
    overrides: file.overrides ?? {},
    cards: file.cards ?? {},
    extra: typeof file.extra === 'string' ? file.extra : '',
  };
}

/** 读全部角色的变量文件（handle → 文件；没有文件的角色不出现）。「变量」面板的「按角色定制」总览用。 */
export async function readAllNpcVariables(dataDir: string, worldId: string): Promise<Record<string, CharacterVariablesFile>> {
  const npcsDir = join(dataDir, 'worlds', worldId, 'npcs');
  const out: Record<string, CharacterVariablesFile> = {};
  let entries: string[] = [];
  try {
    entries = await readdir(npcsDir);
  } catch {
    return out;
  }
  for (const h of entries) {
    const file = await readJson<CharacterVariablesFile | null>(npcVariablesPath(dataDir, worldId, h), null);
    if (file && typeof file === 'object') {
      out[h] = { overrides: file.overrides ?? {}, cards: file.cards ?? {}, extra: typeof file.extra === 'string' ? file.extra : '' };
    }
  }
  return out;
}

/** 写某角色的变量文件（先校验；空节剥除保持文件干净）。 */
export async function writeNpcVariables(dataDir: string, worldId: string, handle: string, file: CharacterVariablesFile): Promise<CharacterVariablesFile> {
  const view = await readRawView(dataDir, worldId);
  validateNpcVariablesFile(handle, file, view);
  const out: CharacterVariablesFile = {};
  if (file.overrides && Object.keys(file.overrides).length) out.overrides = file.overrides;
  if (file.cards && Object.keys(file.cards).length) out.cards = file.cards;
  if (typeof file.extra === 'string' && file.extra.trim()) out.extra = file.extra.trim();
  await atomicWriteJson(npcVariablesPath(dataDir, worldId, handle), out);
  return out;
}
