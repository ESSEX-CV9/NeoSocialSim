import type { LLMProvider } from '../llm/types.js';
import type { ApiClient } from '../api-client.js';
import type { Entity } from '../ecs/types.js';
import type { AgentPromptOverride, LifeLineEntry } from '@socialsim/shared';
import type { TuningService } from '../tuning/tuning-service.js';
import type { NpcStateStore } from '../state/npc-state-store.js';
import { blk, renderStream, applyPromptOverrides, applyToolOverrides, type PromptBlock } from '../prompt/blocks.js';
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

/** CA 系统提示词块（设计 §2）。 */
function caSystemBlocks(): PromptBlock[] {
  return [
    blk('sys.role', '角色', 'static', `你是内容生产前的"档案员"。写手马上要以某个角色的身份发内容，ta 的人设、近况、本次任务都会给你。
写手已经知道近期窗口内的一切——你的职责是翻**窗口之外**的东西：更早的旧帖、跟相关人的旧往来、ta 过去做完的事、世界设定里与本次相关的背景。`),
    blk('sys.tools', '工具说明', 'static', `用工具按需查：search_posts 按关键词搜旧帖（可限定作者 author 和时间段 sinceDate/untilDate，翻几个月前的事就圈时段）、
search_user_interactions 查 ta 和某人过去的互相回复与引用（回复某人前先看看旧往来）、
search_archived_lifelines 翻 ta 自己已经做完归档的事的全记录（简报里的归档索引提示有什么可翻）、
get_user_posts 看某人的帖、browse_timeline 看大家最近在聊什么、read_lore/list_lore 查世界设定（设定索引在简报里）、read_npc_profile 看某人是谁。`),
    blk('sys.output', '产出要求', 'static', `不要自己写帖子、不要做任何发帖/点赞动作。最后把找到的**增量信息**整理成一份材料交给写手；
写手已有的信息不要复述；确实没有值得补的就明说"没有需要补充的"。`),
    blk('sys.privacy', '隐私边界', 'static', `ta 标注"未公开"的私事只供你判断检索方向，**不得**写进给写手的材料。`),
  ];
}

/** 拼 CA 系统提示词（静态块按行连接，与旧单串逐字节一致）。 */
export function buildCaSystem(ov?: AgentPromptOverride): string {
  return renderStream(applyPromptOverrides('system', caSystemBlocks(), ov), { sep: '\n' });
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
  blocks.push(blk('data.whoFor', '你在为谁备料', 'dynamic', `【你在为谁备料】@${entity.profile.handle}(${entity.profile.displayName})`));
  blocks.push(blk('data.persona', 'ta 是谁', 'dynamic', `【ta 是谁】\n${personaText ?? '（无人设文件）'}`));
  const activeLines = (live.lifeLines ?? []).filter((l) => !l.archived);
  if (activeLines.length) {
    const rendered = activeLines
      .map((l) => `${l.visibility === 'private' ? '（未公开）' : ''}${renderLifeLines([l])}`)
      .join('\n');
    blocks.push(blk('data.lifelines', 'ta 最近的日子', 'dynamic', `【ta 最近的日子（进行中）】\n${rendered}`));
  }
  const selfText = renderSelfTimeline(live.selfPosts);
  if (selfText) blocks.push(blk('data.selfPosts', 'ta 最近发过的', 'dynamic', `【ta 最近发过的】\n${selfText}`));
  const eventsText = renderRecentEvents(entity.recentEvents, live.nowSim, windowMs);
  if (eventsText) blocks.push(blk('data.recentEvents', '最近发生在 ta 身上的', 'dynamic', `【最近发生在 ta 身上的】\n${eventsText}`));
  if (briefing.loreIndex?.length) {
    const lines = briefing.loreIndex.map((f) => `- ${f.filename}${f.summary ? ` — ${f.summary}` : ''}`).join('\n');
    blocks.push(blk('data.loreIndex', '世界设定索引', 'dynamic', `【世界设定索引（read_lore 按文件名读全文）】\n${lines}`));
  }
  if (briefing.archivedLines?.length) {
    const lines = briefing.archivedLines
      .map((l) => `- ${l.archiveSummary ?? l.title}（${fmtSimDateTime(l.startedAt)} 起）`)
      .join('\n');
    blocks.push(blk('data.archivedIndex', '归档索引', 'dynamic', `【ta 过去做完的事（归档索引，search_archived_lifelines 可翻全记录）】\n${lines}`));
  }
  blocks.push(blk('data.task', '本次任务', 'dynamic', `【本次任务】${taskDetail}`));
  blocks.push(blk('instr.division', '分工说明', 'static',
    `【分工】以上就是写手已经知道的全部（近期窗口=最近 ${windowHours} 模拟小时）。` +
      `你去翻窗口之外的：更早的旧帖、旧往来、ta 过去做完的事、世界设定里与本次相关的背景。整理成增量材料，已在上面的不要重复。`,
  ));
  let msg = renderStream(applyPromptOverrides('user', blocks, ov));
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
