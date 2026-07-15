import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { pickBand, pickEnumBand, ALIGNMENT_NAMES, TRAIT_NAMES, REL_NAMES, type AgentPromptOverride, type BandExample, type BandExampleGenre, type NpcFewshotRow, type PersonaBand, type PersonaDim, type PersonaDimGroup, type PersonaOverride, type PersonaOverrides, type PersonaPromptConfig, type PromptSection } from '@socialsim/shared';
import type { Entity } from '../ecs/types.js';
import type { TuningService } from '../tuning/tuning-service.js';
import { TRAIT_MAX } from '../ecs/derive-npc.js';
import type { ParamRegistry } from '../state/param-registry.js';
import { req } from '../systems/sm/util.js';
import { blk, renderXml, applyPromptOverrides, fillPlaceholders, type PromptBlock } from './blocks.js';
import { resolveAgentOverride } from './agent-prompt-config.js';
import { resolveContentLanguage } from './content-language.js';
import { fmtSimTime, gateLifeLines, renderFeed, renderLifeLines, renderRecentEvents, renderSelfTimeline, renderThread, type PromptLiveContext } from './live-context.js';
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

/** 组装的可选料：近期窗口（live）、本次体裁（例帖分组排序用，缺省「帖子」）。 */
export interface PromptExtras {
  live?: PromptLiveContext;
  genre?: BandExampleGenre;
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

/** 体裁 → 例帖分组 XML 标签（设计 m5-agent-prompt-defaults §3.2；外层 <examples> 由块 group 包）。 */
const GENRE_GROUP_TAGS: Record<BandExampleGenre, string> = {
  帖子: 'post_examples',
  回复: 'reply_examples',
  引用: 'quote_examples',
  私信: 'dm_examples',
};
const GENRE_ORDER: BandExampleGenre[] = ['帖子', '回复', '引用', '私信'];

function isGenre(v: unknown): v is BandExampleGenre {
  return typeof v === 'string' && (GENRE_ORDER as string[]).includes(v);
}

/** 一条例帖 → XML 例子行（场景标注，零元注释）。 */
function renderExampleLine(scene: string, text: string, macros: Record<string, string>): string {
  return `<example scene="${expandMacros(scene, macros)}">${expandMacros(text, macros)}</example>`;
}

/**
 * 读例帖库（设计 §3.1）：fewshot.json 优先（编辑器序列化写盘）；缺失读旧 fewshot.yaml
 * （ctx 字段映射为 scene）——过渡兼容，作者在编辑器首次存盘即完成迁移。体裁不合闭集按「帖子」并告警。
 */
export function loadFewshotRows(npcDir: string, handle: string): NpcFewshotRow[] {
  const jsonPath = path.join(npcDir, 'fewshot.json');
  if (existsSync(jsonPath)) {
    const parsed = readJsonFile<NpcFewshotRow[]>(jsonPath, []);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((r) => r && Array.isArray(r.examples))
      .map((r) => {
        if (isGenre(r.genre)) return r;
        logger.warn(`persona-prompt: fewshot.json 的 genre「${String(r.genre)}」不是体裁（帖子/回复/引用/私信），按「帖子」处理 @${handle}`);
        return { ...r, genre: '帖子' as BandExampleGenre };
      });
  }
  const raw = readTextFile(path.join(npcDir, 'fewshot.yaml'));
  if (!raw) return [];
  try {
    const parsed = YAML.parse(raw) as Array<{ genre?: string; ctx?: string; examples?: string[] }> | undefined;
    const rows: NpcFewshotRow[] = [];
    for (const row of parsed ?? []) {
      let genre: BandExampleGenre = '帖子';
      if (row.genre !== undefined) {
        if (isGenre(row.genre)) genre = row.genre;
        else logger.warn(`persona-prompt: fewshot.yaml 的 genre「${row.genre}」不是体裁（帖子/回复/引用/私信），按「帖子」处理 @${handle}`);
      }
      const examples = (row.examples ?? []).filter((e): e is string => typeof e === 'string' && !!e.trim());
      if (examples.length) rows.push({ genre, ...(row.ctx?.trim() ? { scene: row.ctx.trim() } : {}), examples });
    }
    return rows;
  } catch (err) {
    logger.warn(`persona-prompt: fewshot.yaml 解析失败 @${handle}: ${String(err)}`);
    return [];
  }
}

/**
 * 例帖全量分组渲染（设计 §3.2，取代按体裁抽样）：作者库全量 + 当前命中档的 band 例帖并组去重；
 * 本次体裁的组排最前（首个例子权重最大）、组内保持作者行序；prompt.examplesCharCap 字符安全闸，
 * 超闸从非当前体裁的组末尾裁起、当前体裁组最后动。
 */
export function renderExamplesBlock(
  fileRows: NpcFewshotRow[],
  bandExamples: BandExample[],
  genre: BandExampleGenre,
  macros: Record<string, string>,
  charCap: number,
): { text: string; total: number } {
  const byGenre = new Map<BandExampleGenre, string[]>();
  const seen = new Set<string>();
  const push = (g: BandExampleGenre, line: string): void => {
    if (seen.has(line)) return;
    seen.add(line);
    if (!byGenre.has(g)) byGenre.set(g, []);
    byGenre.get(g)!.push(line);
  };
  for (const row of fileRows) {
    for (const ex of row.examples) push(row.genre, renderExampleLine(row.scene?.trim() || row.genre, ex, macros));
  }
  for (const ex of bandExamples) push(ex.genre, renderExampleLine(ex.ctx?.trim() || ex.genre, ex.text, macros));

  const orderedGenres = [genre, ...GENRE_ORDER.filter((g) => g !== genre)];
  const render = (): string =>
    orderedGenres
      .filter((g) => byGenre.get(g)?.length)
      .map((g) => `<${GENRE_GROUP_TAGS[g]}>\n${byGenre.get(g)!.join('\n')}\n</${GENRE_GROUP_TAGS[g]}>`)
      .join('\n');
  let text = render();
  // 安全闸：从优先级最低的组（orderedGenres 末尾）的末行裁起
  for (let gi = orderedGenres.length - 1; gi >= 0 && text.length > charCap; gi--) {
    const lines = byGenre.get(orderedGenres[gi]!);
    while (lines?.length && text.length > charCap) {
      lines.pop();
      text = render();
    }
  }
  return { text, total: [...byGenre.values()].reduce((n, a) => n + a.length, 0) };
}

/** RP 身份包裹（设计 m5-agent-prompt-defaults §4.2；导出供覆盖面板列默认块）。 */
export const RP_IDENTITY = `You are the person described below, living your life and posting on your
own social feed. Everything that follows — persona, current state, recent
life — is you, right now. Whatever you write is published exactly as
written; nobody edits or reviews it.`;

/** RP 输出规则（设计 §4.3：英文脚手架 + {{contentLanguage}} 输出语言占位符；导出供覆盖面板列默认块）。 */
export const RP_OUTPUT_RULES = `Write in natural, idiomatic {{contentLanguage}}, exactly as this person
would type on their phone.
Output the post text only — no explanations, no surrounding quotes, no
meta commentary.
Start from what is happening in your life right now. The examples show
your voice, not your topics: never reuse their sentences or openings.
Most posts are one or two casual lines; write longer only when the moment
earns it.
Call people by their display name, the way you would out loud — an
@handle is an address, not what you call someone.
current_state and the recent_* sections are your inner world, not things
you say out loud. Nothing about the system — personas, states, tasks,
tools, AI — ever appears in a post, and you never announce what you are
about to do.`;

/** 维度稳定键 → 中文显示名（提示词标题与预览用；参数查注册表、双轴/性格细项查 shared 固定表）。 */
function dimDisplayName(group: Group, dim: string, params: ParamRegistry): string {
  if (group === 'alignment') return ALIGNMENT_NAMES.find((r) => r.key === dim)?.zh ?? dim;
  if (group === 'traits') return TRAIT_NAMES.find((r) => r.key === dim)?.zh ?? dim;
  return params.get(dim)?.displayName ?? dim;
}

/**
 * 组装一个角色的 RP 提示词。task = 本次任务（如「发一条顶层帖」）。
 * tuning 供显示名（注册表）、例帖字符安全闸（prompt.examplesCharCap）与上下文总闸（context.rp.contextCharCap）。
 * target = 有对象动作（回复/引用）的对方——传入即激活关系下行桥；顶层帖与具体某人无关，不传。
 * extras.live = 近期窗口（自我时间线/串上文；缺省不出这些块）；extras.genre = 本次体裁（例帖分组排序）。
 */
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
  const genre: BandExampleGenre = extras?.genre ?? '帖子';
  const live = extras?.live;
  const { npcDir, macros, global, ov } = loadPersonaConfig(dataDir, worldId, handle);

  const blocks: PromptBlock[] = [];

  // 0) 框架前言（作者可覆盖/前插；默认空不渲染）+ 身份包裹（设计 §4.2）
  blocks.push(blk('sys.preamble', '框架前言', 'static', ''));
  blocks.push(blk('rp.identity', '身份', 'static', RP_IDENTITY, 'identity'));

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

  // 2a) 枚举参数命中段（docs/m5-enum-params.md §6）：当前文本值全等某档 value 即注入；没写该值的档静默不注入。
  {
    const moodMerged = mergeGroup(global.mood, ov.mood);
    for (const meta of params.enums()) {
      const value = entity.vars[meta.name] ?? meta.enumDefault ?? '';
      const band = pickEnumBand(value, moodMerged[meta.name]);
      if (!band) continue;
      const zh = meta.displayName ?? meta.name;
      blocks.push(blk(
        `rp.band.enum.${meta.name}`,
        band.name?.trim() ? `${zh}·${band.name.trim()}` : zh,
        'dynamic',
        renderBand(band),
        'current_state',
        `persona 分档 enum.${meta.name}（值「${value}」）`,
      ));
      for (const ex of band.examples ?? []) bandExamples.push(ex);
    }
  }

  // 2b) 关系下行桥（设计 m5-npc-state-machine 关系阶段化·叙事面）：只在有对象的动作（回复/引用）参与。
  // 三层落点顺位：指定对象（npcs/<handle>/relations/<对方handle>.json）→ 角色对任何人（persona-overrides.rel）
  // → 全局通用（persona-prompt.rel）。层内按值命中档，档位缺口回落下一层。
  // 维度两面：好感 affinity（态度冷热，无边=0 中性）+ 熟悉度 salience（处了多深，无边=0 陌生；
  // 引擎随互动累积、随模拟时间衰减——sm/relationship.ts）。维度闭集=REL_NAMES，配置里的未知维度跳过。
  if (target) {
    const perTarget = readJsonFile<Record<string, PersonaBand[]>>(
      path.join(npcDir, 'relations', `${target.handle}.json`), {});
    const relDims = new Set([...Object.keys(global.rel ?? {}), ...Object.keys(ov.rel ?? {}), ...Object.keys(perTarget)]);
    const edge = entity.relationships.get(target.userId);
    for (const dim of relDims) {
      if (!REL_NAMES.some((r) => r.key === dim)) continue; // 闭集外的配置维度不消费
      const value = dim === 'affinity' ? edge?.affinity ?? 0 : edge?.salience ?? 0;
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
        `rel 分档 ${zh}（对 @${target.handle} 值 ${value.toFixed(dim === 'salience' ? 2 : 1)}，层=${layer}）`,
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
    // 首页时间线（设计 m5-player-presence.md §1.1）：她打开手机看到的流——关注流优先、全局补足。
    // 真人的帖自然混在其中；刷到什么理不理全归她（引擎只端时间线，不做主）。
    if (live.feed?.length) {
      blocks.push(blk('rp.live.feed', '你首页刷到的', 'dynamic', renderFeed(live.feed),
        'feed', `首页时间线（关注流优先，${live.feed.length} 条）`));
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

  // 3) 例帖库（设计 m5-agent-prompt-defaults §3.2）：作者库全量 + 命中档 band 例帖并组去重、
  //    本次体裁组在前、prompt.examplesCharCap 安全闸。
  const fileRows = loadFewshotRows(npcDir, handle);
  const examplesCharCap = req<number>(tuning, 'prompt.examplesCharCap');
  const rendered = renderExamplesBlock(fileRows, bandExamples, genre, macros, examplesCharCap);
  if (rendered.text) {
    blocks.push(blk('rp.examples', '例帖库', 'dynamic', rendered.text, 'examples', `few-shot 全量（共 ${rendered.total} 条，体裁=${genre} 组在前）`));
  }

  // 4) 全局/覆盖的额外说明
  const extra = (ov.extra ?? global.extra ?? '').trim();
  if (extra) blocks.push(blk('rp.extra', '补充说明', 'dynamic', extra, 'notes', 'persona extra'));

  // 4b) 输出规则（命令式与描述式分离：数据段只放数据，"别怎样"统一进这里；输出语言经 {{contentLanguage}} 回填）
  blocks.push(blk('rp.output_rules', '输出规则', 'static', RP_OUTPUT_RULES, 'output_rules'));

  // 5) 本次任务
  blocks.push(blk('rp.task', '任务', 'dynamic', task, 'task', '本次动作'));

  // 作者覆盖（system 流：override 静态块 / 前后插入 / 重排）→ 占位符回填 → 渲染逐块。
  // rp 与 rp_round 共用 'rp' 系统覆盖；调用方没给才自解析（避免重复读盘）。
  const eff = promptOverride ?? resolveAgentOverride(dataDir, worldId, 'rp');
  const finalBlocks = fillPlaceholders(applyPromptOverrides('system', blocks, eff), {
    contentLanguage: resolveContentLanguage(dataDir, worldId, entity.profile.language),
  });

  // 上下文总闸（context.rp.contextCharCap，宽松只防失控）：超闸先砍列表块最老的一半，再超才硬截尾。
  const cap = req<number>(tuning, 'context.rp.contextCharCap');
  let system = renderXml(finalBlocks);
  if (system.length > cap) {
    for (const b of finalBlocks) {
      if (b.key === 'rp.live.selfPosts' || b.key === 'rp.live.events' || b.key === 'rp.live.feed') {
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
 * 维度 = alignment/traits/mood 三组下行桥配置里出现的 + 注册表里所有自定义参数（清单 #32，未配档的也出维度）。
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
  // 自定义/未配档参数（清单 #32）：注册表里有、但上面 mood 组下行桥还没给它写档位的参数也出维度，
  // 让作者在预览里拨动——配了下行桥档位即影响提示词，没配则先可见（去下行桥给它加档）。
  const seen = new Set(dims.map((d) => d.name));
  const moodBands = mergeGroup(global.mood, ov.mood);
  for (const meta of params.list()) {
    if (seen.has(meta.name)) continue;
    const value = valueOf(entity, 'mood', meta.name);
    if (typeof value !== 'number') continue; // 无运行值的（派生未算等）跳过
    const bandDefs = moodBands[meta.name] ?? [];
    const hitBand = pickBand(value, bandDefs);
    const bands = bandDefs.map((b) => ({
      ...(b.min !== undefined ? { min: b.min } : {}),
      ...(b.max !== undefined ? { max: b.max } : {}),
      hit: b === hitBand,
    }));
    dims.push({ group: 'mood', name: meta.name, zh: meta.displayName ?? meta.name, value, range: meta.range, bands });
  }
  // 枚举参数维度（docs/m5-enum-params.md §8）：拨杆是下拉（values），分档按值全等命中。
  for (const meta of params.enums()) {
    if (seen.has(meta.name)) continue;
    const value = entity.vars[meta.name] ?? meta.enumDefault ?? '';
    const bandDefs = (moodBands[meta.name] ?? []).filter((b) => b.value !== undefined);
    const hitBand = pickEnumBand(value, bandDefs);
    dims.push({
      group: 'mood',
      name: meta.name,
      zh: meta.displayName ?? meta.name,
      value,
      range: [0, 0],
      kind: 'enum',
      values: meta.values ?? [],
      bands: bandDefs.map((b) => ({ value: b.value!, hit: b === hitBand })),
    });
  }
  return dims;
}
