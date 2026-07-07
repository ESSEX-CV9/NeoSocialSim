import type { LLMProvider, ToolDefinition } from '../llm/types.js';
import type { ApiClient } from '../api-client.js';
import type { Entity } from '../ecs/types.js';
import type { AgentPromptOverride, LifeLineEntry } from '@socialsim/shared';
import type { TuningService } from '../tuning/tuning-service.js';
import type { NpcStateStore } from '../state/npc-state-store.js';
import { blk, renderXml, applyPromptOverrides, applyToolOverrides, type PromptBlock } from '../prompt/blocks.js';
import { resolveAgentOverride } from '../prompt/agent-prompt-config.js';
import { AgentRuntime } from '../llm/agent-runtime.js';
import { createReadToolExecutor, fmtSimDateTime, type ToolExecutor, type ToolExecutorOptions } from '../llm/tools.js';
import { searchArchivedLifelines } from '../llm/tool-defs.js';
import type { LLMScheduler } from '../llm/scheduler.js';
import type { TraceSink } from '../trace/trace-sink.js';
import { renderLifeLines, renderRecentEvents, renderSelfTimeline, type PromptLiveContext } from '../prompt/live-context.js';
import { req } from '../systems/sm/util.js';
import { logger } from '../logger.js';

/**
 * CA 备料 agent（设计 m5-llm-statemachine-bridge §2.1；上下文按 docs/llm-layer/m5-context-assembly.md §3.2）：
 * 长尾检索员——跳出写手的第一人称任务视角，检索**近期窗口之外**的深历史与世界资料，整理成增量材料交给写手。
 *
 * 必给全量（CA 了解得越全，检索方向越准）：角色人设全文 + 与写手相同的近期窗口内容（自我时间线/近身事件）
 * + 本次任务全貌（回复时含对方与原帖）+ 窗口边界的明示（"写手已知最近 X 小时内的事，你去翻更早更远的"）
 * + 两张索引卡（lore 文件索引 / 归档生活线索引——始终进上下文，是检索的地图）。
 * 检索面（L3，全只读）：search_posts 按作者+关键字+时间范围、search_user_interactions 查双人旧往来、
 * search_archived_lifelines 翻自己完结归档的线（store 背书，只搜本人）、read_lore/list_lore 等世界公开资料。
 */

/**
 * CA 系统提示词块（设计 §2；功能 agent：身份+目标 / 工作方式(策略) / 产出 / 边界；XML 分区）。
 * 不再逐个复述工具——"每个工具是什么"归工具 description，系统里只留策略。导出供覆盖面板列默认块。
 */
export function caSystemBlocks(): PromptBlock[] {
  return [
    blk('role', '角色', 'static',
      `你是一个内容检索 agent。写手马上要以某个角色的身份发一条内容。
你的目标：检索出写手还不知道、且与本次发帖相关的历史信息——窗口之外的旧帖、旧往来、归档旧事、世界设定——整理成增量材料交给写手。写手已掌握近期窗口内的一切，无需重复。`, 'role'),
    blk('how_to_work', '工作方式', 'static',
      `用给你的检索工具按需查，几条策略：
- 回复某人前，先翻你俩过去的往来，别把旧交情当陌生人。
- 要翻几个月前的事，就圈好时间段再搜，别漫无目的。
- 简报里给了世界设定索引和归档索引——那是你的地图，按图去读全文。`, 'how_to_work'),
    blk('output', '产出', 'static',
      `把找到的、写手还不知道的增量信息，整理成一份材料交给写手。
- 写手已经知道的（简报里有的）不要复述。
- 确实没有值得补的，直接说"没有需要补充的"。
- 你只备料：不写帖子，不做任何发帖、点赞、关注等动作。`, 'output'),
    blk('boundaries', '边界', 'static',
      `简报里标"未公开"的私事，只供你判断往哪个方向检索，绝不能写进交给写手的材料。`, 'boundaries'),
  ];
}

/** 拼 CA 系统提示词（XML 分区）。 */
export function buildCaSystem(ov?: AgentPromptOverride): string {
  return renderXml(applyPromptOverrides('system', caSystemBlocks(), ov));
}

export interface CaResult {
  material: string;
  toolCalls: number;
  tokens: { input: number; output: number };
}

/** CA 的必给简报（写手已知的全量信息 + 本次任务全貌 + 两张索引卡）。 */
export interface CaBriefing {
  entity: Entity;
  /** 角色人设全文（character.yaml 宏展开；无文件为 null）。 */
  personaText: string | null;
  /** 近期窗口（自我时间线等，与写手同一份）。 */
  live: PromptLiveContext;
  /** 本次任务全貌（回复时含对方与原帖全文）。 */
  taskDetail: string;
  /** 索引卡：世界设定文件清单（filename + 一行摘要）。runContextAssembly 装配，失败为空。 */
  loreIndex?: { filename: string; summary: string }[];
  /** 索引卡：ta 已归档生活线的一行式索引。runContextAssembly 从 store 装配。 */
  archivedLines?: LifeLineEntry[];
}

/** 归档生活线条目全文渲染（检索工具命中后给 CA 看的形态）。 */
export function renderArchivedLine(l: LifeLineEntry): string {
  const span = `${fmtSimDateTime(l.startedAt)} ～ ${l.archivedAt ? fmtSimDateTime(l.archivedAt) : '?'}`;
  const index = l.archiveSummary ? `（索引：${l.archiveSummary}）` : '';
  return `【${l.title}】${span}${index}\n${l.status}`;
}

/** 组装 CA 的用户消息（导出供冒烟断言）。超出 context.ca.contextCharCap 截尾并告警。 */
export function buildCaUserMessage(tuning: TuningService, briefing: CaBriefing, ov?: AgentPromptOverride): string {
  const { entity, personaText, live, taskDetail } = briefing;
  const windowHours = req<number>(tuning, 'context.recentWindow.simHours');
  const windowMs = windowHours * 3_600_000;
  const blocks: PromptBlock[] = [];
  blocks.push(blk('subject', '你在为谁备料', 'dynamic', `@${entity.profile.handle}（${entity.profile.displayName}）`, 'subject'));
  blocks.push(blk('persona', 'ta 是谁', 'dynamic', personaText ?? '（无人设文件）', 'persona'));
  const activeLines = (live.lifeLines ?? []).filter((l) => !l.archived);
  if (activeLines.length) {
    const rendered = activeLines
      .map((l) => `${l.visibility === 'private' ? '（未公开）' : ''}${renderLifeLines([l])}`)
      .join('\n');
    blocks.push(blk('recent_life', 'ta 最近的日子', 'dynamic', rendered, 'recent_life'));
  }
  const selfText = renderSelfTimeline(live.selfPosts);
  if (selfText) blocks.push(blk('recent_posts', 'ta 最近发过的', 'dynamic', selfText, 'recent_posts'));
  const eventsText = renderRecentEvents(entity.recentEvents, live.nowSim, windowMs);
  if (eventsText) blocks.push(blk('recent_events', '最近发生在 ta 身上的', 'dynamic', eventsText, 'recent_events'));
  if (briefing.loreIndex?.length) {
    const lines = briefing.loreIndex.map((f) => `- ${f.filename}${f.summary ? ` — ${f.summary}` : ''}`).join('\n');
    blocks.push(blk('lore_index', '世界设定索引', 'dynamic', lines, 'lore_index'));
  }
  if (briefing.archivedLines?.length) {
    const lines = briefing.archivedLines
      .map((l) => `- ${l.archiveSummary ?? l.title}（${fmtSimDateTime(l.startedAt)} 起）`)
      .join('\n');
    blocks.push(blk('archive_index', '归档索引', 'dynamic', lines, 'archive_index'));
  }
  blocks.push(blk('task', '本次任务', 'dynamic', taskDetail, 'task'));
  blocks.push(blk('instructions', '分工说明', 'static',
    `以上是写手已知的全部（近期窗口=最近 ${windowHours} 模拟小时）。去翻窗口之外与本次相关的，整理成增量材料，已有的别重复。`,
  ));
  let msg = renderXml(applyPromptOverrides('user', blocks, ov));
  const cap = req<number>(tuning, 'context.ca.contextCharCap');
  if (msg.length > cap) {
    logger.warn(`CA 简报超上下文总闸（${msg.length} > ${cap} 字符），已截尾 @${entity.profile.handle}`);
    msg = msg.slice(0, cap);
  }
  return msg;
}

/**
 * CA 的完整工具面 = HTTP 只读工具 + store 背书的归档生活线检索。
 * 归档检索闭包钉死本人 userId——只搜自己的线（别人的线是"她不知道的事"，设计 §2 隔离）。
 */
export function createCaToolExecutor(
  api: ApiClient,
  store: NpcStateStore,
  userId: string,
  options?: ToolExecutorOptions,
): ToolExecutor {
  const base = createReadToolExecutor(api, options);
  return {
    definitions: [...base.definitions, searchArchivedLifelines],
    async execute(name, input, ctx) {
      if (name === 'search_archived_lifelines') {
        const hits = store.searchArchivedLifeLines(userId, String(input.query ?? ''));
        if (!hits.length) return JSON.stringify({ note: '没有匹配的归档记录' });
        return hits.map(renderArchivedLine).join('\n\n');
      }
      return base.execute(name, input, ctx);
    },
  };
}

/** CA 工具集定义（导出供覆盖面板列默认说明；仅取定义、execute 不触发，故 api/store 用空桩）。 */
export function caToolDefs(): ToolDefinition[] {
  return createCaToolExecutor({} as ApiClient, {} as NpcStateStore, '').definitions;
}

/** CA 审计落库依赖（gm_agent_log kind='ca'）：调用方给了才落，冒烟/预览可不给。 */
export interface CaAudit {
  trace: TraceSink;
  simNow: number;
}

/**
 * 为一次发帖/回复备料：全量简报（含两张索引卡）+ 只读工具 agentic 循环。
 * 上限（步数/产出）取自 tuning context.ca。索引卡装配失败容错为空（不因索引挂掉整个不备料）。
 */
export async function runContextAssembly(
  provider: LLMProvider,
  model: string,
  scheduler: LLMScheduler,
  api: ApiClient,
  adminToken: string,
  tuning: TuningService,
  store: NpcStateStore,
  briefing: CaBriefing,
  audit?: CaAudit,
  ov?: AgentPromptOverride,
): Promise<CaResult> {
  const entity = briefing.entity;
  const token = entity.auth?.token ?? '';
  const eff = ov ?? (tuning.worldId ? resolveAgentOverride(tuning.root, tuning.worldId, 'ca') : undefined);
  const timelineLimit = req<number>(tuning, 'context.ca.timelineLimit');
  // 索引卡装配（始终进上下文，是检索的地图；调用方没给才自取）
  if (briefing.loreIndex === undefined) {
    try {
      const data = (await api.get('/api/admin/lore', adminToken)) as { files?: { filename: string; summary: string }[] };
      briefing.loreIndex = (data.files ?? []).map((f) => ({ filename: f.filename, summary: f.summary }));
    } catch (err) {
      logger.warn(`CA lore 索引卡装配失败（继续无索引备料）@${entity.profile.handle}: ${String(err)}`);
      briefing.loreIndex = [];
    }
  }
  if (briefing.archivedLines === undefined) {
    briefing.archivedLines = store
      .listLifeLines(entity.profile.userId, { includeArchived: true })
      .filter((l) => l.archived);
  }
  const executor = createCaToolExecutor(api, store, entity.profile.userId, {
    timelineLimit,
    mediaLimit: req<number>(tuning, 'media.searchLimit'),
    mediaRating: req<string>(tuning, 'media.searchRating'),
    mediaTagLimit: req<number>(tuning, 'media.tagsPerCandidate'),
  });
  const runtime = new AgentRuntime(provider, { ...executor, definitions: applyToolOverrides(executor.definitions, eff) });
  const userMessage = buildCaUserMessage(tuning, briefing, eff);
  let res;
  try {
    res = await scheduler.enqueue('normal', `CA:${entity.profile.handle}`, () =>
      runtime.run({
        systemPrompt: buildCaSystem(eff),
        userMessage,
        toolContext: { token, adminToken, userId: entity.profile.userId, handle: entity.profile.handle },
        model,
        maxSteps: req<number>(tuning, 'context.ca.maxSteps'),
        maxTokens: req<number>(tuning, 'context.ca.maxOutputTokens'),
      }),
    );
  } catch (err) {
    if (audit) {
      audit.trace.emitAgentLog({
        at: Date.now(),
        simTime: audit.simNow,
        kind: 'ca',
        taskLabel: `CA:@${entity.profile.handle}`,
        summary: `备料失败：${String(err).slice(0, 120)}`,
        detail: JSON.stringify({ task: briefing.taskDetail, error: String(err) }),
      });
    }
    throw err;
  }
  const toolCalls = res.log.filter((e) => e.role === 'tool').length;
  if (audit) {
    audit.trace.emitAgentLog({
      at: Date.now(),
      simTime: audit.simNow,
      kind: 'ca',
      taskLabel: `CA:@${entity.profile.handle}`,
      summary: `检索 ${toolCalls} 次，材料 ${res.finalText.length} 字`,
      detail: JSON.stringify({ task: briefing.taskDetail, material: res.finalText, log: res.log, tokens: res.totalTokens }),
    });
  }
  return { material: res.finalText, toolCalls, tokens: res.totalTokens };
}
