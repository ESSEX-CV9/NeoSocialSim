/**
 * 参数注册表文件读写（编辑器后端直读写，不经社交站、不经模拟器）。
 * 全局：data/global-config/params.json（入 git，仓库管理——面板不写它）。
 * 世界级：data/worlds/<id>/params.json（自定义参数 + 对内置参数的世界级覆盖），模拟器按 deep-merge 消费。
 *
 * 服务端复检「三道闸」的最后一道（前端实时校验只是体验，落盘校验在这里）：
 *  - ID / 显示名须为合法标识符，且与既有参数的名字/ID、性格细项、计数信号跨命名空间互不相撞（{x} 指代唯一）；
 *  - 公式 / 基线算式里的 {引用} 必须全部认识，否则拒存；
 *  - 内置参数的 ID 不可经此新建（世界级条目允许=对内置的覆盖）。
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { TRAIT_NAMES, SIGNAL_NAMES, extractRefs } from '@socialsim/shared';

/** params.json 单个条目的原始形态（与模拟器 param-registry 解析口径一致，编辑器不重定义语义）。 */
export type RawParamEntry = Record<string, unknown>;

export interface ParamsView {
  /** 全局注册表（内置种子）：稳定键 → 条目。 */
  global: Record<string, RawParamEntry>;
  /** 世界级（自定义 + 覆盖）：稳定键 → 条目。 */
  world: Record<string, RawParamEntry>;
}

const IDENT_RE = /^[A-Za-z_一-龥][A-Za-z0-9_一-龥]*$/;

function globalPath(dataDir: string): string {
  return join(dataDir, 'global-config', 'params.json');
}
function worldPath(dataDir: string, worldId: string): string {
  return join(dataDir, 'worlds', worldId, 'params.json');
}

async function readParamsFile(path: string): Promise<Record<string, RawParamEntry>> {
  try {
    const raw = JSON.parse((await readFile(path, 'utf-8')).replace(/^﻿/, '')) as { params?: Record<string, RawParamEntry> };
    return raw.params ?? {};
  } catch {
    return {};
  }
}

/** 读全局 + 世界级参数注册表（面板展示两层与来源）。 */
export async function readParams(dataDir: string, worldId: string): Promise<ParamsView> {
  return {
    global: await readParamsFile(globalPath(dataDir)),
    world: await readParamsFile(worldPath(dataDir, worldId)),
  };
}

/** 校验失败抛 Error（路由层转 400）。 */
export function validateParamEntry(
  key: string,
  entry: RawParamEntry,
  view: ParamsView,
): void {
  if (!IDENT_RE.test(key)) throw new Error(`ID「${key}」不是合法标识符（中英文/数字/下划线，不含空格与运算符字符）`);
  const displayName = typeof entry.displayName === 'string' ? entry.displayName.trim() : '';
  if (displayName && !IDENT_RE.test(displayName)) throw new Error(`名字「${displayName}」不是合法标识符`);

  // 跨命名空间唯一：名字/ID 与其他参数的名字/ID、性格细项、计数信号互不相撞（排除自身条目）。
  const taken = new Map<string, string>(); // 名 → 归属描述
  for (const { key: k, zh } of [...TRAIT_NAMES, ...SIGNAL_NAMES]) {
    taken.set(k, `性格细项/计数信号「${zh}」`);
    taken.set(zh, `性格细项/计数信号「${zh}」`);
  }
  for (const [k, e] of [...Object.entries(view.global), ...Object.entries(view.world)]) {
    if (k === key) continue; // 自身（更新场景/对内置的覆盖）
    taken.set(k, `参数「${k}」`);
    const dn = typeof e.displayName === 'string' ? e.displayName.trim() : '';
    if (dn) taken.set(dn, `参数「${k}」`);
  }
  const clashKey = taken.get(key);
  if (clashKey) throw new Error(`ID「${key}」与${clashKey}相撞（公式 {${key}} 会指代不明）`);
  if (displayName) {
    const clashName = taken.get(displayName);
    if (clashName) throw new Error(`名字「${displayName}」与${clashName}相撞（公式 {${displayName}} 会指代不明）`);
  }

  // 枚举型（docs/m5-enum-params.md）：候选值必给且不重复、初始值须在候选集（自由填放宽）、数值专属字段不许带。
  if (entry.kind === 'enum') {
    const values = Array.isArray(entry.values)
      ? (entry.values as unknown[]).filter((v): v is string => typeof v === 'string' && !!v.trim()).map((v) => v.trim())
      : [];
    if (!values.length) throw new Error('枚举参数必须给至少一个候选值');
    if (new Set(values).size !== values.length) throw new Error('枚举参数的候选值有重复');
    const freeText = entry.freeText === true;
    const baseline = typeof entry.baseline === 'string' ? entry.baseline.trim() : '';
    if (baseline && !freeText && !values.includes(baseline)) throw new Error(`初始值「${baseline}」不在候选集里`);
    for (const f of ['formula', 'decay', '幅度梯子', '状态档'] as const) {
      if (entry[f] !== undefined) throw new Error(`枚举参数不支持「${f}」（数值参数专属）`);
    }
    return; // 枚举 baseline 是文本值，不做 {引用} 校验
  }

  // 公式 / 字符串基线的 {引用} 必须全部认识（引用集 = 全部数值参数名字/ID + 性格细项 + 计数信号，含本条目自身；
  // 枚举参数不进引用集——值是文本，进不了数值算式）。
  const known = new Set<string>([...taken.keys(), key, ...(displayName ? [displayName] : [])]);
  for (const [k, e] of [...Object.entries(view.global), ...Object.entries(view.world)]) {
    if (e.kind !== 'enum') continue;
    known.delete(k);
    const dn = typeof e.displayName === 'string' ? e.displayName.trim() : '';
    if (dn) known.delete(dn);
  }
  for (const field of ['formula', 'baseline'] as const) {
    const v = entry[field];
    if (typeof v !== 'string' || !v.trim()) continue;
    const { braced } = extractRefs(v);
    const unknown = braced.filter((t) => !known.has(t));
    if (unknown.length) throw new Error(`${field === 'formula' ? '公式' : '基线'}里有未知引用：${unknown.map((u) => `{${u}}`).join('、')}`);
  }
}

/** 写世界级条目（自定义参数或对内置的覆盖）。先过校验；返回更新后的两层视图。 */
export async function writeWorldParam(
  dataDir: string,
  worldId: string,
  key: string,
  entry: RawParamEntry,
): Promise<ParamsView> {
  const view = await readParams(dataDir, worldId);
  validateParamEntry(key, entry, view);
  const path = worldPath(dataDir, worldId);
  const world = { ...view.world, [key]: entry };
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify({ params: world }, null, 2), 'utf-8');
  return { global: view.global, world };
}

/** 删世界级条目（自定义参数整个消失；内置的覆盖被删即回落全局）。 */
export async function deleteWorldParam(dataDir: string, worldId: string, key: string): Promise<ParamsView> {
  const view = await readParams(dataDir, worldId);
  if (!(key in view.world)) return view;
  const world = { ...view.world };
  delete world[key];
  await writeFile(worldPath(dataDir, worldId), JSON.stringify({ params: world }, null, 2), 'utf-8');
  return { global: view.global, world };
}
