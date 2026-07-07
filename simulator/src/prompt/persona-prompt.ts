import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { pickBand, ALIGNMENT_NAMES, TRAIT_NAMES, REL_NAMES, type AgentPromptOverride, type BandExample, type BandExampleGenre, type PersonaBand, type PersonaDim, type PersonaDimGroup, type PersonaOverride, type PersonaOverrides, type PersonaPromptConfig, type PromptSection } from '@socialsim/shared';
import type { Entity } from '../ecs/types.js';
import type { TuningService } from '../tuning/tuning-service.js';
import { TRAIT_MAX } from '../ecs/derive-npc.js';
import type { ParamRegistry } from '../state/param-registry.js';
import { req } from '../systems/sm/util.js';
import { blk, renderXml, applyPromptOverrides, type PromptBlock } from './blocks.js';
import { resolveAgentOverride } from './agent-prompt-config.js';
import { fmtSimTime, gateLifeLines, renderLifeLines, renderRecentEvents, renderSelfTimeline, renderThread, type PromptLiveContext } from './live-context.js';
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

/** 组装的可选料：近期窗口（live）、本次体裁（例帖按体裁过滤，缺省「帖子」）、随机源（例帖补足抽样；缺省定值种子，预览稳定）。 */
export interface PromptExtras {
  live?: PromptLiveContext;
  genre?: BandExampleGenre;
  rng?: () => number;
}

/** Activity 状态 → 当下语境的人话。 */
const ACTIVITY_ZH: Record<string, string> = {
  Offline: '不在线',
  Lurking: '挂着但只潜水看',
  Browsing: '在刷时间线',
  Composing: '正想发点什么',
  InThread: '正追着一串讨论看',
  Beefing: '正在跟人对线',
  Hyped: '正兴奋上头',
  Tilted: '刚吃瘪心态不太好',
};

/** 定值种子 PRNG（mulberry32）：无外部随机源时例帖抽样可复现（预览/冒烟稳定）。 */
function defaultRng(seed = 1): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 无放回抽样 k 个（Fisher–Yates 前缀）。 */
function sampleWithoutReplacement<T>(arr: T[], k: number, rng: () => number): T[] {
  if (k >= arr.length) return [...arr];
  const a = [...arr];
  for (let i = 0; i < k; i++) {
    const j = i + Math.floor(rng() * (a.length - i));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a.slice(0, k);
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

/** 读某角色的人设全文（character.yaml，宏展开）。CA 备料与 Status 回写的必给件。 */
export function readCharacterProfile(dataDir: string, worldId: string, handle: string): string | null {
  const npcDir = path.join(dataDir, 'worlds', worldId, 'npcs', handle);
  const raw = readTextFile(path.join(npcDir, 'character.yaml'));
  if (!raw) return null;
  const macros = readJsonFile<Record<string, string>>(path.join(npcDir, 'macros.json'), {});
  return expandMacros(raw.trim(), macros);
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

/** 一条结构化例帖 → XML 例子（照大凤人设 dialogue_examples 的场景标注思路，零元注释）。 */
function renderExample(ex: BandExample, macros: Record<string, string>): string {
  const scene = ex.ctx?.trim() ? expandMacros(ex.ctx.trim(), macros) : ex.genre;
  return `<example scene="${scene}">${expandMacros(ex.text, macros)}</example>`;
}

/** RP 输出规则（标杆范式：命令式与描述式分离——数据段只放数据，"别怎样"统一进这里；导出供覆盖面板列默认块）。 */
export const RP_OUTPUT_RULES = `只输出帖子正文：不解释、不加引号、不带前后缀。
保持人设，别把内部状态（current_state / recent_context 里的设定）当成话说出来。
你是真人发社交媒体：不出现"设定""状态""任务""工具""AI"这类词，也不预告你要做什么。
篇幅像随手发。`;

/** 维度稳定键 → 中文显示名（提示词标题与预览用；参数查注册表、双轴/性格细项查 shared 固定表）。 */
function dimDisplayName(group: Group, dim: string, params: ParamRegistry): string {
  if (group === 'alignment') return ALIGNMENT_NAMES.find((r) => r.key === dim)?.zh ?? dim;
  if (group === 'traits') return TRAIT_NAMES.find((r) => r.key === dim)?.zh ?? dim;
  return params.get(dim)?.displayName ?? dim;
}

/**
 * 组装一个角色的 RP 提示词。task = 本次任务（如「发一条顶层帖」）。
 * tuning 供显示名（注册表）、示例帖上限（prompt.fewShotCap）与上下文总闸（context.rp.contextCharCap）。
 * target = 有对象动作（回复/引用）的对方——传入即激活关系下行桥；顶层帖与具体某人无关，不传。
 * extras.live = 近期窗口（自我时间线/串上文；缺省不出这些块）；extras.genre = 本次体裁（例帖过滤）；
 * extras.rng = 例帖补足抽样的随机源（实时路径传每帖种子 RNG，使组合每次不同）。
 */
/** 内容语言代码 → 提示词人话标签；未知代码回落用代码本身。 */
const LANGUAGE_LABELS: Record<string, string> = { zh: '中文', en: '英文', ja: '日文', ko: '韩文' };

export function buildPersonaPrompt(
  dataDir: string,
  worldId: string,
  entity: Entity,
  task: string,
  tuning: TuningService,
  target?: PromptTarget,
  extras?: PromptExtras,
  promptOverride?: AgentPromptOverride,
): RpPrompt {
  const handle = entity.profile.handle;
  const params = tuning.params();
  const fewShotCap = req<number>(tuning, 'prompt.fewShotCap');
  const genre: BandExampleGenre = extras?.genre ?? '帖子';
  const rng = extras?.rng ?? defaultRng();
  const live = extras?.live;
  const { npcDir, macros, global, ov } = loadPersonaConfig(dataDir, worldId, handle);

  const blocks: PromptBlock[] = [];

  // 0) 框架前言（作者可覆盖/前插；默认空不渲染）
  blocks.push(blk('sys.preamble', '框架前言', 'static', ''));

  // 1) 基础人设（character.yaml，宏展开）
  const charRaw = readTextFile(path.join(npcDir, 'character.yaml'));
  if (charRaw) {
    blocks.push(blk('rp.persona', '基础人设', 'dynamic', expandMacros(charRaw.trim(), macros), 'role', `npcs/${handle}/character.yaml`));
  }

  // 2) 各参数当前命中档的完整模块（下行桥）。标题用中文显示名（会进 LLM 提示词），source 保留键供预览溯源。
  const bandExamples: BandExample[] = [];
  for (const group of ['alignment', 'traits', 'mood'] as Group[]) {
    const merged = mergeGroup(global[group], ov[group]);
    for (const dim of Object.keys(merged)) {
      const value = valueOf(entity, group, dim);
      if (typeof value !== 'number') continue;
      const band = pickBand(value, merged[dim]);
      if (!band) continue;
      const zh = dimDisplayName(group, dim, params);
      blocks.push(blk(
        `rp.band.${group}.${dim}`,
        band.name?.trim() ? `${zh}·${band.name.trim()}` : zh,
        'dynamic',
        renderBand(band),
        'current_state',
        `persona 分档 ${group}.${dim}（值 ${value.toFixed(1)}）`,
      ));
      for (const ex of band.examples ?? []) bandExamples.push(ex);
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
      blocks.push(blk(
        `rp.rel.${target.handle}.${dim}`,
        band.name?.trim() ? `对${who}·${band.name.trim()}` : `对${who}的态度`,
        'dynamic',
        renderBand(band),
        'current_state',
        `rel 分档 ${zh}（对 @${target.handle} 值 ${value.toFixed(1)}，层=${layer}）`,
      ));
      for (const ex of band.examples ?? []) bandExamples.push(ex);
    }
  }

  // 2c) 近期窗口必给块（设计 docs/llm-layer/m5-context-assembly.md §3.1）：她此刻脑子里本来就装着的东西。
  if (live) {
    const windowMs = req<number>(tuning, 'context.recentWindow.simHours') * 3_600_000;
    // 生活线（§7.2）：公开条目全量；私密条目按相关性门控（触发文本=本次任务）。帖子从线上长出来。
    if (live.lifeLines?.length) {
      const gated = gateLifeLines(live.lifeLines, task);
      const privateCount = gated.filter((l) => l.visibility === 'private').length;
      if (gated.length) {
        blocks.push(blk('rp.live.lifelines', '你最近的日子', 'dynamic', renderLifeLines(gated),
          'recent_life', `生活线（进行中 ${gated.length} 条${privateCount ? `，含门控放行 ${privateCount} 条` : ''}）`));
      }
    }
    if (live.selfPosts.length) {
      blocks.push(blk('rp.live.selfPosts', '你最近发过的', 'dynamic', renderSelfTimeline(live.selfPosts),
        'recent_posts', `自我时间线（近 ${live.selfPosts.length} 条）`));
    }
    const eventsText = renderRecentEvents(entity.recentEvents, live.nowSim, windowMs);
    if (eventsText) {
      blocks.push(blk('rp.live.events', '最近发生在你身上的', 'dynamic', eventsText, 'recent_events', '近身事件流水'));
    }
    if (live.threadPath?.length) {
      blocks.push(blk('rp.live.thread', '这串对话的来龙去脉', 'dynamic', renderThread(live.threadPath, live.selfInThread),
        'thread', '串上文（根帖→被回复帖）'));
    }
    const stateZh = ACTIVITY_ZH[entity.activity.state] ?? entity.activity.state;
    blocks.push(blk('rp.live.now', '当下', 'dynamic', `现在是 ${fmtSimTime(live.nowSim)}，你${stateZh}。`, 'now', '模拟时钟 + 活动状态'));
  }

  // 3) 示例帖（设计 §11 选取规则）：按本次体裁过滤（宁缺毋滥）→ 命中档例帖优先全收 → 基础库随机补足到上限。
  const fewRaw = readTextFile(path.join(npcDir, 'fewshot.yaml'));
  const fileExamples: BandExample[] = [];
  if (fewRaw) {
    try {
      const parsed = YAML.parse(fewRaw) as Array<{ genre?: string; ctx?: string; examples?: string[] }> | undefined;
      for (const blk of parsed ?? []) {
        let blkGenre: BandExampleGenre = '帖子';
        if (blk.genre !== undefined) {
          if ((['帖子', '回复', '引用', '私信'] as const).includes(blk.genre as BandExampleGenre)) {
            blkGenre = blk.genre as BandExampleGenre;
          } else {
            logger.warn(`persona-prompt: fewshot.yaml 的 genre「${blk.genre}」不是体裁（帖子/回复/引用/私信），按「帖子」处理 @${handle}`);
          }
        }
        for (const ex of blk.examples ?? []) {
          fileExamples.push({ genre: blkGenre, ...(blk.ctx ? { ctx: blk.ctx } : {}), text: ex });
        }
      }
    } catch (err) {
      logger.warn(`persona-prompt: fewshot.yaml 解析失败 @${handle}: ${String(err)}`);
    }
  }
  const bandHit = bandExamples.filter((ex) => ex.genre === genre);
  const fileHit = fileExamples.filter((ex) => ex.genre === genre);
  const picked = sampleWithoutReplacement(bandHit, fewShotCap, rng);
  picked.push(...sampleWithoutReplacement(fileHit, fewShotCap - picked.length, rng));
  const examples = [...new Set(picked.map((ex) => renderExample(ex, macros)))];
  if (examples.length) {
    blocks.push(blk('rp.examples', '腔调样本', 'dynamic', examples.join('\n'), 'voice_examples', `few-shot（体裁=${genre}：命中档 ${bandHit.length} 条优先 + 基础库随机补足）`));
  }

  // 4) 全局/覆盖的额外说明
  const extra = (ov.extra ?? global.extra ?? '').trim();
  if (extra) blocks.push(blk('rp.extra', '补充说明', 'dynamic', extra, 'notes', 'persona extra'));

  // 4b) 内容语言（可选）：档案设了 language 才加，明确约束发帖语言；缺省不加（由人设文件的语言隐式决定）。
  const lang = entity.profile.language?.trim();
  if (lang) {
    blocks.push(blk('rp.language', '语言', 'dynamic', `你只用${LANGUAGE_LABELS[lang] ?? lang}发帖。`, 'language', '账号语言'));
  }

  // 4c) 输出规则（命令式与描述式分离：数据段只放数据，"别怎样"统一进这里）
  blocks.push(blk('rp.output_rules', '输出规则', 'static', RP_OUTPUT_RULES, 'output_rules'));

  // 5) 本次任务
  blocks.push(blk('rp.task', '任务', 'dynamic', task, 'task', '本次动作'));

  // 作者覆盖（system 流：override 静态块 / 前后插入 / 重排），再渲染逐块。
  // rp 与 rp_round 共用 'rp' 系统覆盖；调用方没给才自解析（避免重复读盘）。
  const eff = promptOverride ?? resolveAgentOverride(dataDir, worldId, 'rp');
  const finalBlocks = applyPromptOverrides('system', blocks, eff);

  // 上下文总闸（context.rp.contextCharCap，宽松只防失控）：超闸先砍列表块最老的一半，再超才硬截尾。
  const cap = req<number>(tuning, 'context.rp.contextCharCap');
  let system = renderXml(finalBlocks);
  if (system.length > cap) {
    for (const b of finalBlocks) {
      if (b.key === 'rp.live.selfPosts' || b.key === 'rp.live.events') {
        const lines = b.text.split('\n');
        b.text = lines.slice(Math.floor(lines.length / 2)).join('\n');
      }
    }
    system = renderXml(finalBlocks);
    if (system.length > cap) {
      logger.warn(`RP 提示词超上下文总闸（${system.length} > ${cap} 字符），已硬截尾 @${handle}`);
      system = system.slice(0, cap);
    }
  }
  // 逐块明细（预览面板用；空块与被覆盖后仍空的块不列）
  const sections: PromptSection[] = finalBlocks
    .filter((b) => b.text.length > 0 || b.before || b.after)
    .map((b) => {
      let text = b.text;
      if (b.before) text = `${b.before}\n\n${text}`;
      if (b.after) text = `${text}\n\n${b.after}`;
      return { title: b.label, source: b.source ?? '', text };
    });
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
