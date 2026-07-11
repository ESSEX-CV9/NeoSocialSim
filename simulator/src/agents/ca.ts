import type { LLMProvider, ToolDefinition } from '../llm/types.js';
import type { ApiClient } from '../api-client.js';
import type { Entity } from '../ecs/types.js';
import type { AgentPromptOverride, LifeLineEntry } from '@socialsim/shared';
import type { TuningService } from '../tuning/tuning-service.js';
import type { NpcStateStore } from '../state/npc-state-store.js';
import { blk, renderXml, applyPromptOverrides, applyToolOverrides, fillPlaceholders, type PromptBlock } from '../prompt/blocks.js';
import { resolveAgentOverride } from '../prompt/agent-prompt-config.js';
import { resolveContentLanguage } from '../prompt/content-language.js';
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

/** CA 无增量可补时的哨兵回复（设计 m5-agent-prompt-defaults §5.3）：提交链识别此串即视为空料。 */
export const CA_NO_MATERIAL = 'No additional material.';

/** 判 CA 产出是否等于空料哨兵（剥首尾引号/句点差异，防模型加壳）。 */
export function isCaNoMaterial(text: string): boolean {
  const t = text.trim().replace(/^["'「『]|["'」』]$/g, '').trim().toLowerCase();
  const sentinel = CA_NO_MATERIAL.toLowerCase();
  return t === sentinel || t === sentinel.replace(/\.$/, '');
}

/**
 * CA 系统提示词块（设计 m5-agent-prompt-defaults §5：英文脚手架，身份+目标 / 输入结构 / 策略 /
 * 产出与逃生舱 / 隐私边界 / 好坏例对照 / 尾部回指）。"每个工具是什么"归工具 description，系统里只留策略。
 * {{windowHours}}/{{contentLanguage}} 由 buildCaSystem 回填。导出供覆盖面板列默认块。
 */
export function caSystemBlocks(): PromptBlock[] {
  return [
    blk('role', '角色', 'static',
      `You are the research assistant inside a social-media simulation. A writer
agent is about to post as a character. The writer already knows everything
in the recent window (roughly the last {{windowHours}} in-world hours);
your job is to dig up what it cannot see — older posts, past interactions,
archived life events, world lore — and deliver a briefing of genuinely new
material. You succeed when the writer can reference the character's deeper
history naturally, the way a real person remembers their own past.`, 'role'),
    blk('environment', '输入结构', 'static',
      `Each request contains, in XML sections:
- subject and persona: who you are researching for, and who they are.
- recent_life / recent_posts / recent_events: the recent window.
  Everything here is already known to the writer — treat it as the map of
  what NOT to repeat, and as clues to which older threads are worth digging.
- lore_index and archive_index: tables of contents for world-lore files
  and the character's archived past. They are pointers only — read the
  full text with your tools before citing anything from them.
- counterpart_dossier (when present): background material about the person
  this task involves. Each fact is tagged with who could plausibly know
  it — the boundaries section says how the tags gate what you may brief.
  The untagged sketch at its top counts as [common knowledge].
- relationship (when present): how well the subject knows the other person —
  guidance on how hard to dig, not permission to brief anything. It does not
  relax the boundaries below.
- task: what the writer is about to do. For replies it names the other
  person and quotes the post being replied to.`, 'environment'),
    blk('how_to_work', '工作方式', 'static',
      `Search with intent, not breadth:
- Replying to someone? Check the two accounts' past interactions first.
  An old acquaintance must never read like a stranger.
- The task points at something months old? Constrain the search to that
  date range instead of paging through recent results.
- An index line looks relevant? Read the full document — index summaries
  lose the concrete detail that makes material usable.
- Two or three focused searches that come back empty ARE the answer:
  there is no deeper history. Stop searching and say so.`, 'how_to_work'),
    blk('output', '产出', 'static',
      `Deliver the briefing in {{contentLanguage}}, as short sourced facts the
writer can weave into prose — dates, who said what, how something ended,
each with where it came from (post date / archive / lore file).
- Include only what the recent window does not contain; never restate it.
- Nothing worth adding? Reply exactly "No additional material." — an
  empty briefing is better than padding.
- You research only: never draft the post, never post, like or follow.`, 'output'),
    blk('boundaries', '边界', 'static',
      `Entries marked private (未公开) may guide where you search, but the facts
themselves must never appear in the briefing — the writer's post must not
leak them.
When a counterpart_dossier is present, its tags gate the briefing:
- [common knowledge] facts are public reputation — use freely when relevant.
- [known only to close acquaintances] facts may enter the briefing ONLY when
  the material you retrieved (past interactions between the two accounts,
  relationship notes) shows the subject actually knows this person; a
  stranger's briefing must not contain them.
- [private — guides your search, never appears in the briefing] facts follow
  the same rule as 未公开 entries above.`, 'boundaries'),
    blk('examples', '好坏例', 'static',
      `<example>
Task: reply to @old_fan_88, who asked what became of the naginata prop.
Good: search_user_interactions(subject, old_fan_88) shows they talked in
April; search_posts(author=subject, April, "薙刀") finds the finished-
commission post with its paint details. Briefing: two dated facts, plus
"old_fan_88 has commented on her props before — a familiar face."
Bad: skipping the interaction check and briefing generic lore instead.
</example>
<example>
Task: a routine top-level post about the character's day.
Good: one check for related older threads; nothing relevant — reply
"No additional material."
Bad: ten unfocused searches, then a briefing that paraphrases the
character's own recent posts back to the writer.
</example>`, 'examples'),
    blk('closing', '尾部回指', 'static',
      `Search what the recent window can't see; report only what's new; when
there is nothing, say so.`),
  ];
}

/** 拼 CA 系统提示词（XML 分区 + 占位符回填）。 */
export function buildCaSystem(params: { windowHours: number; contentLanguage: string }, ov?: AgentPromptOverride): string {
  return renderXml(fillPlaceholders(applyPromptOverrides('system', caSystemBlocks(), ov), params));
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
  /**
   * 对方档案材料（设计 m5-player-presence.md §2.3）：本次任务涉及的那个人若有玩家档案，
   * 调用方读出后填此字段。CA 按层级标注与检索到的关系证据决定下发多少——信息隔离的关卡在 CA。
   * 渲染不带"真人/玩家"字样（盲评）。
   */
  counterpartDossier?: { handle: string; name?: string; persona?: string; facts?: { text: string; visibility: 'common' | 'insider' | 'private' }[] };
  /**
   * 主角对本次任务对方的熟悉度（#20，salience 0..1；有对方的任务才给）。只影响 CA 挖掘力度——
   * 越熟越深挖两人旧事、陌生人扫一眼即止（预算插值 + 提示词一句效率引导）。**不放宽信息隔离**：
   * 内幕事实仍须检索到证据才写（boundaries 段不动）。无对方（顶层帖等）不填 = 满预算。
   */
  counterpartFamiliarity?: number;
}

/** 熟悉度 → CA 挖掘力度的效率引导（英文脚手架；只指导挖多深，不授权写内幕）。 */
export function familiaritySearchHint(salience: number): string {
  if (salience >= 0.6) return `The subject knows this person well — there is likely shared history worth digging into. Spend the effort to surface it.`;
  if (salience >= 0.3) return `The subject and this person have crossed paths before — check what actually passed between them.`;
  if (salience > 0) return `Barely an acquaintance — a quick check of any past contact is enough.`;
  return `No established relationship — one interaction check, then rely on their public track record.`;
}

/** 对方档案材料的渲染（层级标注为英文脚手架；正文保持原语言）。导出供冒烟断言。 */
export function renderCounterpartDossier(d: NonNullable<CaBriefing['counterpartDossier']>): string {
  const who = d.name ? `${d.name} (@${d.handle})` : `@${d.handle}`;
  const lines: string[] = [`About ${who}:`];
  if (d.persona) lines.push(d.persona);
  const TAG: Record<string, string> = {
    common: '[common knowledge]',
    insider: '[known only to close acquaintances]',
    private: '[private — guides your search, never appears in the briefing]',
  };
  for (const f of d.facts ?? []) lines.push(`- ${TAG[f.visibility]} ${f.text}`);
  return lines.join('\n');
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
  if (briefing.counterpartDossier) {
    blocks.push(blk('counterpart_dossier', '对方档案材料', 'dynamic', renderCounterpartDossier(briefing.counterpartDossier), 'counterpart_dossier'));
  }
  if (briefing.counterpartFamiliarity !== undefined) {
    blocks.push(blk('relationship', '与对方的熟悉度', 'dynamic', familiaritySearchHint(briefing.counterpartFamiliarity), 'relationship'));
  }
  blocks.push(blk('task', '本次任务', 'dynamic', taskDetail, 'task'));
  blocks.push(blk('instructions', '分工说明', 'static',
    `Everything above is what the writer already knows (recent window = the
last {{windowHours}} in-world hours). Retrieve what lies outside it that
bears on this task, and deliver the incremental briefing.`,
  ));
  let msg = renderXml(fillPlaceholders(applyPromptOverrides('user', blocks, ov), { windowHours }));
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
  const worldId = tuning.worldId ?? '';
  const eff = ov ?? (worldId ? resolveAgentOverride(tuning.root, worldId, 'ca') : undefined);
  const sysParams = {
    windowHours: req<number>(tuning, 'context.recentWindow.simHours'),
    contentLanguage: resolveContentLanguage(tuning.root, worldId, entity.profile.language),
  };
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
  // 熟悉度→挖掘力度（#20）：有对方则按 salience 在下限与上限间插值搜索预算与产出上限；
  // 无对方（顶层帖等）满预算。熟悉度只调力度、不放宽隔离（内幕仍须检索证据，见 boundaries）。
  const ceilSteps = req<number>(tuning, 'context.ca.maxSteps');
  const ceilTokens = req<number>(tuning, 'context.ca.maxOutputTokens');
  let maxSteps = ceilSteps, maxTokens = ceilTokens;
  if (briefing.counterpartFamiliarity !== undefined) {
    const floorSteps = req<number>(tuning, 'context.ca.strangerMaxSteps');
    const floorTokens = req<number>(tuning, 'context.ca.strangerMaxOutputTokens');
    const t = Math.max(0, Math.min(1, briefing.counterpartFamiliarity));
    maxSteps = Math.round(floorSteps + (ceilSteps - floorSteps) * t);
    maxTokens = Math.round(floorTokens + (ceilTokens - floorTokens) * t);
  }
  let res;
  try {
    res = await scheduler.enqueue('normal', `CA:${entity.profile.handle}`, () =>
      runtime.run({
        systemPrompt: buildCaSystem(sysParams, eff),
        userMessage,
        toolContext: { token, adminToken, userId: entity.profile.userId, handle: entity.profile.handle },
        model,
        maxSteps,
        maxTokens,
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
  // 空料哨兵（设计 §5.3）：CA 明说没有增量 → 材料按空处理（不注入备料块）；审计仍记原文。
  const material = isCaNoMaterial(res.finalText) ? '' : res.finalText;
  if (audit) {
    audit.trace.emitAgentLog({
      at: Date.now(),
      simTime: audit.simNow,
      kind: 'ca',
      taskLabel: `CA:@${entity.profile.handle}`,
      summary: material ? `检索 ${toolCalls} 次，材料 ${material.length} 字` : `检索 ${toolCalls} 次，无增量材料`,
      detail: JSON.stringify({ task: briefing.taskDetail, material: res.finalText, log: res.log, tokens: res.totalTokens }),
    });
  }
  return { material, toolCalls, tokens: res.totalTokens };
}
