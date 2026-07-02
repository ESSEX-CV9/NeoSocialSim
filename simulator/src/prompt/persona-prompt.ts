import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { pickBand, ALIGNMENT_NAMES, TRAIT_NAMES, REL_NAMES, type BandExample, type PersonaBand, type PersonaDim, type PersonaDimGroup, type PersonaOverride, type PersonaOverrides, type PersonaPromptConfig, type PromptSection } from '@socialsim/shared';
import type { Entity } from '../ecs/types.js';
import type { TuningService } from '../tuning/tuning-service.js';
import { TRAIT_MAX } from '../ecs/derive-npc.js';
import type { ParamRegistry } from '../state/param-registry.js';
import { req } from '../systems/sm/util.js';
import { logger } from '../logger.js';

/**
 * 下行桥·模拟器侧消费（设计 docs/llm-layer/m5-llm-statemachine-bridge.md §3.1）：把角色当前数值翻成喂 RP 的提示词。
 *
 * 直读世界文件夹配置（模拟器自己读文件、不绕社交站）：
 *   全局默认分档 data/global-config/persona-prompt.json
 * + 每角色覆盖    data/worlds/<id>/persona-overrides.json[handle]（稀疏，逐维覆盖、没写的回落全局）
 * + 基础人设      data/worlds/<id>/npcs/<handle>/character.yaml（{{宏}} 用同目录 macros.json 展开）
 * + 示例帖        data/worlds/<id>/npcs/<handle>/fewshot.yaml
 *
 * 拼成 RP 的角色提示词 = 基础人设 + 各参数当前命中档的完整模块 + 示例帖 + 本次任务，逐块标来源（供预览复用）。
 * 每次调用重读文件（编辑器存盘即热生效）。
 */

export interface RpPrompt {
  /** 拼好的完整系统提示词。 */
  system: string;
  /** 逐块明细（预览面板用）。 */
  sections: PromptSection[];
}

/** 有对象动作（回复/引用）的对方身份：关系下行桥按 userId 查好感值、按 handle 找对方专属档。 */
export interface PromptTarget {
  userId: string;
  handle: string;
  displayName?: string;
}

type Group = 'alignment' | 'traits' | 'mood';

function readJsonFile<T>(filePath: string, fallback: T): T {
  if (!existsSync(filePath)) return fallback;
  try {
    return JSON.parse(readFileSync(filePath, 'utf-8').replace(/^﻿/, '')) as T;
  } catch (err) {
    logger.warn(`persona-prompt: 解析失败 ${filePath}: ${String(err)}`);
    return fallback;
  }
}

function readTextFile(filePath: string): string | null {
  if (!existsSync(filePath)) return null;
  try {
    return readFileSync(filePath, 'utf-8').replace(/^﻿/, '');
  } catch {
    return null;
  }
}

/** 展开 {{key}} 宏（键可含中文；缺失的宏原样保留，便于作者发现漏配）。 */
function expandMacros(text: string, macros: Record<string, string>): string {
  return text.replace(/\{\{\s*([^}\s][^}]*?)\s*\}\}/g, (m, k: string) => (k in macros ? macros[k]! : m));
}

/** 把全局分档与该角色覆盖按维度合并（覆盖整条替换该维度）。 */
function mergeGroup(
  globalG: Record<string, PersonaBand[]> | undefined,
  ovG: Record<string, PersonaBand[]> | undefined,
): Record<string, PersonaBand[]> {
  return { ...(globalG ?? {}), ...(ovG ?? {}) };
}

interface LoadedPersonaConfig {
  worldDir: string;
  npcDir: string;
  macros: Record<string, string>;
  global: PersonaPromptConfig;
  ov: PersonaOverride;
}

/** 读该角色的下行桥配置（全局默认 + 该角色覆盖 + 宏）。buildPersonaPrompt 与 describePersonaDims 共用、每次重读热生效。 */
function loadPersonaConfig(dataDir: string, worldId: string, handle: string): LoadedPersonaConfig {
  const worldDir = path.join(dataDir, 'worlds', worldId);
  const npcDir = path.join(worldDir, 'npcs', handle);
  const macros = readJsonFile<Record<string, string>>(path.join(npcDir, 'macros.json'), {});
  const global = readJsonFile<PersonaPromptConfig>(path.join(dataDir, 'global-config', 'persona-prompt.json'), {
    alignment: {}, traits: {}, mood: {}, extra: '',
  });
  const overrides = readJsonFile<PersonaOverrides>(path.join(worldDir, 'persona-overrides.json'), {});
  return { worldDir, npcDir, macros, global, ov: overrides[handle] ?? {} };
}

/** 取某维度的当前数值：alignment 自档案双轴、traits 自派生性格细项、mood 自运行时参数池。 */
function valueOf(entity: Entity, group: Group, dim: string): number | undefined {
  if (group === 'alignment') return (entity.profile.alignment as unknown as Record<string, number>)[dim];
  if (group === 'traits') return (entity.profile.persona as unknown as Record<string, number>)[dim];
  return entity.mood[dim];
}

/** 把命中档的模块渲染成一段刻画文字（行为指导 + 语气/爱聊/底线 + 作者扩展段）。 */
function renderBand(band: PersonaBand): string {
  const parts: string[] = [band.behavior.trim()];
  const ttt: string[] = [];
  if (band.tone?.trim()) ttt.push(`语气：${band.tone.trim()}`);
  if (band.topics?.trim()) ttt.push(`爱聊：${band.topics.trim()}`);
  if (band.taboo?.trim()) ttt.push(`底线：${band.taboo.trim()}`);
  if (ttt.length) parts.push(ttt.join('；'));
  for (const [k, v] of Object.entries(band.extra ?? {})) if (v?.trim()) parts.push(`${k}：${v.trim()}`);
  return parts.filter(Boolean).join('\n');
}

/** 一条结构化例帖 → 提示词行：-（体裁｜场景）内容。 */
function renderExample(ex: BandExample, macros: Record<string, string>): string {
  const ctx = ex.ctx?.trim();
  return `-（${ex.genre}${ctx ? `｜${expandMacros(ctx, macros)}` : ''}）${expandMacros(ex.text, macros)}`;
}

/** 维度稳定键 → 中文显示名（提示词标题与预览用；参数查注册表、双轴/性格细项查 shared 固定表）。 */
function dimDisplayName(group: Group, dim: string, params: ParamRegistry): string {
  if (group === 'alignment') return ALIGNMENT_NAMES.find((r) => r.key === dim)?.zh ?? dim;
  if (group === 'traits') return TRAIT_NAMES.find((r) => r.key === dim)?.zh ?? dim;
  return params.get(dim)?.displayName ?? dim;
}

/**
 * 组装一个角色的 RP 提示词。task = 本次任务（如「发一条顶层帖」）。
 * tuning 供显示名（注册表）与示例帖条数上限（prompt.fewShotCap）。
 * target = 有对象动作（回复/引用）的对方——传入即激活关系下行桥；顶层帖与具体某人无关，不传。
 */
export function buildPersonaPrompt(
  dataDir: string,
  worldId: string,
  entity: Entity,
  task: string,
  tuning: TuningService,
  target?: PromptTarget,
): RpPrompt {
  const handle = entity.profile.handle;
  const params = tuning.params();
  const fewShotCap = req<number>(tuning, 'prompt.fewShotCap');
  const { npcDir, macros, global, ov } = loadPersonaConfig(dataDir, worldId, handle);

  const sections: PromptSection[] = [];

  // 1) 基础人设（character.yaml，宏展开）
  const charRaw = readTextFile(path.join(npcDir, 'character.yaml'));
  if (charRaw) {
    sections.push({ title: '基础人设', source: `npcs/${handle}/character.yaml`, text: expandMacros(charRaw.trim(), macros) });
  }

  // 2) 各参数当前命中档的完整模块（下行桥）。标题用中文显示名（会进 LLM 提示词），source 保留键供预览溯源。
  const bandExamples: string[] = [];
  for (const group of ['alignment', 'traits', 'mood'] as Group[]) {
    const merged = mergeGroup(global[group], ov[group]);
    for (const dim of Object.keys(merged)) {
      const value = valueOf(entity, group, dim);
      if (typeof value !== 'number') continue;
      const band = pickBand(value, merged[dim]);
      if (!band) continue;
      const zh = dimDisplayName(group, dim, params);
      sections.push({
        title: band.name?.trim() ? `${zh}·${band.name.trim()}` : zh,
        source: `persona 分档 ${group}.${dim}（值 ${value.toFixed(1)}）`,
        text: renderBand(band),
      });
      for (const ex of band.examples ?? []) bandExamples.push(renderExample(ex, macros));
    }
  }

  // 2b) 关系下行桥（设计 m5-npc-state-machine 关系阶段化·叙事面）：只在有对象的动作（回复/引用）参与。
  // 三层落点顺位：指定对象（npcs/<handle>/relations/<对方handle>.json）→ 角色对任何人（persona-overrides.rel）
  // → 全局通用（persona-prompt.rel，一般人对各好感档的态度）。层内按值命中档，档位缺口回落下一层。
  // v1 维度只有好感 affinity（值 = 关系组件 A→B 边，无边 = 0 中性）；熟悉度 salience 按设计留位。
  if (target) {
    const perTarget = readJsonFile<Record<string, PersonaBand[]>>(
      path.join(npcDir, 'relations', `${target.handle}.json`), {});
    const relDims = new Set([...Object.keys(global.rel ?? {}), ...Object.keys(ov.rel ?? {}), ...Object.keys(perTarget)]);
    for (const dim of relDims) {
      if (dim !== 'affinity') continue; // v1 只消费好感维度
      const value = entity.relationships.get(target.userId)?.affinity ?? 0;
      const layers: Array<[string, PersonaBand[] | undefined]> = [
        ['指定对象', perTarget[dim]],
        ['任何人', ov.rel?.[dim]],
        ['全局', global.rel?.[dim]],
      ];
      let band: PersonaBand | undefined;
      let layer = '';
      for (const [layerName, bands] of layers) {
        band = pickBand(value, bands);
        if (band) { layer = layerName; break; }
      }
      if (!band) continue;
      const who = target.displayName?.trim() ? `${target.displayName}（@${target.handle}）` : `@${target.handle}`;
      const zh = REL_NAMES.find((r) => r.key === dim)?.zh ?? dim;
      sections.push({
        title: band.name?.trim() ? `对${who}·${band.name.trim()}` : `对${who}的态度`,
        source: `rel 分档 ${zh}（对 @${target.handle} 值 ${value.toFixed(1)}，层=${layer}）`,
        text: renderBand(band),
      });
      for (const ex of band.examples ?? []) bandExamples.push(renderExample(ex, macros));
    }
  }

  // 3) 示例帖（few-shot：命中档结构化例帖优先 + fewshot.yaml 基础库，宏展开、去重、截断）
  const fewRaw = readTextFile(path.join(npcDir, 'fewshot.yaml'));
  const fileExamples: string[] = [];
  if (fewRaw) {
    try {
      const parsed = YAML.parse(fewRaw) as Array<{ genre?: string; examples?: string[] }> | undefined;
      for (const blk of parsed ?? []) {
        for (const ex of blk.examples ?? []) {
          fileExamples.push(renderExample({ genre: '帖子', ...(blk.genre ? { ctx: blk.genre } : {}), text: ex }, macros));
        }
      }
    } catch (err) {
      logger.warn(`persona-prompt: fewshot.yaml 解析失败 @${handle}: ${String(err)}`);
    }
  }
  const examples = [...new Set([...bandExamples, ...fileExamples])].slice(0, fewShotCap);
  if (examples.length) {
    sections.push({ title: '示例帖', source: 'few-shot（命中档 + fewshot.yaml）', text: examples.join('\n') });
  }

  // 4) 全局/覆盖的额外说明
  const extra = (ov.extra ?? global.extra ?? '').trim();
  if (extra) sections.push({ title: '补充说明', source: 'persona extra', text: extra });

  // 5) 本次任务
  sections.push({ title: '任务', source: '本次动作', text: task });

  const system = sections.map((s) => `【${s.title}】\n${s.text}`).join('\n\n');
  return { system, sections };
}

/** 某维度的滑块范围：alignment 双轴 ±100、traits 0~上限（slangDensity 0~1）、mood 取参数注册表声明的范围。 */
function rangeOf(group: Group, dim: string, params: ParamRegistry): [number, number] {
  if (group === 'alignment') return [-100, 100]; // 善恶/秩序双轴定义域（docs/m5-npc-state-machine.md Layer 1）
  if (group === 'traits') return [0, (TRAIT_MAX as Record<string, number>)[dim] ?? 100];
  return params.get(dim)?.range ?? [0, 100];
}

/**
 * 列出一个角色当前所有可拨的下行桥维度（供预览面板画滑块 + 分档标尺 + 高亮命中档）。
 * 维度 = 该角色合并后的下行桥配置里出现的那些（现仅 alignment/traits/mood 三组，未泛化到自定义参数，属第三片）。
 * value 取角色当前态、可被预览的假想值覆盖（调用方先把覆盖值写进 entity 再调本函数）。
 */
export function describePersonaDims(dataDir: string, worldId: string, entity: Entity, params: ParamRegistry): PersonaDim[] {
  const { global, ov } = loadPersonaConfig(dataDir, worldId, entity.profile.handle);
  const dims: PersonaDim[] = [];
  for (const group of ['alignment', 'traits', 'mood'] as Group[]) {
    const merged = mergeGroup(global[group], ov[group]);
    for (const name of Object.keys(merged)) {
      const value = valueOf(entity, group, name);
      if (typeof value !== 'number') continue;
      const hitBand = pickBand(value, merged[name]);
      const bands = (merged[name] ?? []).map((b) => ({
        ...(b.min !== undefined ? { min: b.min } : {}),
        ...(b.max !== undefined ? { max: b.max } : {}),
        hit: b === hitBand,
      }));
      dims.push({ group: group as PersonaDimGroup, name, zh: dimDisplayName(group, name, params), value, range: rangeOf(group, name, params), bands });
    }
  }
  return dims;
}
