import type { AgentPromptOverride, ConcernEntry, LifeIntent, LifeLineEntry, LifeMediaRef, NarrativeEvent } from '@socialsim/shared';
import type { LLMProvider, ToolDefinition } from '../llm/types.js';
import type { LLMScheduler } from '../llm/scheduler.js';
import type { TuningService } from '../tuning/tuning-service.js';
import type { ApiClient } from '../api-client.js';
import type { Entity } from '../ecs/types.js';
import type { NpcStateStore } from '../state/npc-state-store.js';
import { blk, renderXml, applyPromptOverrides, applyToolOverrides, fillPlaceholders, type PromptBlock } from '../prompt/blocks.js';
import { resolveAgentOverride } from '../prompt/agent-prompt-config.js';
import { resolveContentLanguage } from '../prompt/content-language.js';
import { AgentRuntime, type AgentLogEntry } from '../llm/agent-runtime.js';
import type { ToolContext, ToolExecutor, ToolResult } from '../llm/tools.js';
import { searchMedia } from '../llm/tool-defs.js';
import { MediaSession, createMediaToolExecutor, type MediaToolOptions } from '../llm/media-tools.js';
import { fmtSimTime, renderLifeLines, renderRecentEvents, renderSelfTimeline, type PromptLiveContext } from '../prompt/live-context.js';
import { req } from '../systems/sm/util.js';
import { logger } from '../logger.js';

/**
 * 生活线推演 agent（第四类，设计 docs/llm-layer/m5-context-assembly.md §3.4）：按节奏推进角色的
 * 线下生活叙事，并排她当天的发帖意向。与 Status 的分工：Status 把发生的事沉淀成**数值**，
 * 推演把发生的事沉淀成**叙事**——数值管"什么状态"，叙事管"在干什么"。
 *
 * 输入含私密与旁白（推演是她的"内心视角"，无隔离）；**旁白只进这里**——由推演翻成她视角的转述
 * 落进生活线，这是旁白进入 NPC 世界的唯一通道（§8.3）。工具为闭集（写操作全部落 store/entity），
 * 外加只读的 search_media（关联素材的主路是关键字自由搜索）。
 */

export type LifeRunReason = 'first' | 'cadence' | 'stale' | 'gap' | 'manual';

const REASON_TASK: Record<LifeRunReason, string> = {
  first:
    'Her life threads do not exist yet. Using her persona, the story guidance and what she has already posted, establish what her days currently look like (a few ongoing threads), then lay out her upcoming posting plan.',
  cadence:
    'Routine advance: the time noted below has passed since the last run. Move her days forward by that much, then re-lay her upcoming posting plan.',
  stale:
    'She is about to post, but her life threads have not been advanced for a while. Catch her days up to now first, then re-lay the posting plan.',
  gap:
    'The simulation was suspended for a stretch (duration below). Live those days out in one pass — close what would have ended, let happen what would have happened — then re-lay the posting plan.',
  manual:
    'The author triggered a run manually: move her days forward by the elapsed time and re-lay the posting plan.',
};

/**
 * 半 LLM 版任务文案：不提发帖计划——半 LLM 的发帖调度归引擎（FSM），推演只维护"日子在过"
 * 的叙事供 RP/CA/Status 消费（设计 m5-context-assembly §1.5 决定权跟驱动模式走）。
 */
const REASON_TASK_NO_PLAN: Record<LifeRunReason, string> = {
  first:
    'Her life threads do not exist yet. Using her persona, the story guidance and what she has already posted, establish what her days currently look like (a few ongoing threads).',
  cadence:
    'Routine advance: the time noted below has passed since the last run. Move her days forward by that much.',
  stale:
    'She is about to post, but her life threads have not been advanced for a while. Catch her days up to now.',
  gap:
    'The simulation was suspended for a stretch (duration below). Live those days out in one pass — close what would have ended, let happen what would have happened.',
  manual:
    'The author triggered a run manually: move her days forward by the elapsed time.',
};

/** 发帖计划面归谁：纯 LLM 自己排计划（意向表工具与相关文案在），半 LLM 归引擎（全部剥除）。 */
export function lifePlansOwnPosts(entity: Entity): boolean {
  return entity.profile.drivingMode === 'pure_llm';
}

/**
 * 生活推演系统提示词块（设计 m5-agent-prompt-defaults §7：英文脚手架；身份+目标 / 输入结构 /
 * 工作方式(含 persistence) / 叙事纪律(含内容语言)）。工具"怎么用"归各自 description。导出供覆盖面板列默认块。
 */
export function lifeSystemBlocks(plansOwnPosts = true): PromptBlock[] {
  return [
    blk('role', '角色', 'static',
      `You are the life-simulation agent of a social-platform character. You
maintain her offline life — what she is actually busy with when she is
not posting. Your goal: given her persona, the story guidance, world
events and her recent experience, move her days forward by exactly the
time that has passed${plansOwnPosts ? `, and lay out her upcoming posting plan` : ``}.`, 'role'),
    blk('environment', '输入结构', 'static',
      `Each request contains, in XML sections: who she is (persona), the
author's story guidance, her ongoing threads (active_lines, each with an
id your tools refer to), her archived past, world events currently
unfolding, things weighing on her mind about specific people (concerns —
let them surface naturally: mostly they just color her days, sometimes
they grow into a thread), her recent posts and what recently happened to
her, ${plansOwnPosts ? `her currently pending posting plan, ` : ``}and the current in-world time
with how long has passed since the last run.`, 'environment'),
    blk('how_to_work', '工作方式', 'static',
      `- Advance each ongoing thread with concrete, filled-in narration — what
  happened, how it felt, what comes next. A one-line update is not
  maintenance.
- Close threads that have naturally ended; open new ones as life brings
  them, staying within the given limit of concurrent threads.
${plansOwnPosts ? `- Re-lay her posting plan: how many posts, roughly when, about what,
  tied to which thread. In a busy stretch, planning few or none is
  realistic.
` : ``}- Adjust her schedule temporarily when life demands it (crunch nights,
  sickness); it reverts on its own.
- When a thread needs material (finished photos, a haul), search for it
  and link it to the thread.
Keep going until the days are fully caught up${plansOwnPosts ? ` and the plan is re-laid` : ``},
then summarize what you did in two or three sentences.`, 'how_to_work'),
    blk('narrative', '叙事纪律', 'static',
      `- Threads marked private are maintained like any other; they are simply
  the part of her life she does not post about.
- World events reach her only as she would plausibly hear of or
  experience them — retell them from her viewpoint inside her threads,
  never copy the announcement text.
- Everything advances in proportion to elapsed time: days pass, life
  moves.
- Her days happen in concrete named places, with named brands and named
  people — vague narration reads fake and the fakeness leaks into her
  posts. Reuse names already in her threads and the world events; invent
  a specific one when something new enters her life.
  Good: "腻子买的是田宫的补土，在闲鱼蹲到半价". Bad: "买了些材料".
- Write all narration in {{contentLanguage}} — it feeds directly into
  how she writes her posts.`, 'narrative'),
  ];
}

/** 拼生活推演系统提示词（XML 分区 + 占位符回填）。plansOwnPosts=false（半 LLM）时剥除发帖计划相关文案。 */
export function buildLifeSystem(params: { contentLanguage: string; plansOwnPosts?: boolean }, ov?: AgentPromptOverride): string {
  return renderXml(fillPlaceholders(applyPromptOverrides('system', lifeSystemBlocks(params.plansOwnPosts ?? true), ov), {
    contentLanguage: params.contentLanguage,
  }));
}

/** 推演的一次运行结果（审计与控制口回显用）。 */
export interface LifeRunResult {
  summary: string;
  toolCalls: number;
  /** 已落库的操作摘要（逐条）。 */
  applied: string[];
  log: AgentLogEntry[];
  userMessage: string;
}

export interface LifeBriefing {
  /** 人设全文（character.yaml 宏展开）。 */
  personaText: string | null;
  /** 剧情引导（lifeline.yaml 的 guidance）。 */
  guidance?: string;
  /** 近期窗口（selfPosts + lifeLines 全量含私密；recentEvents 从 entity 读）。 */
  live: PromptLiveContext;
  /** 归档线的一行索引（她"过去的大事"）。 */
  archivedSummaries: string[];
  /** 波及她、已进入公开阶段的旁白事件。 */
  narrative: NarrativeEvent[];
  /** 她心里惦记的事（心事档案 open 条目；剧情 agent 与作者维护，推演只消费）。 */
  concerns?: ConcernEntry[];
  /** 她现有的待发意向（让推演知道已排了什么）。 */
  pendingIntents: LifeIntent[];
  reason: LifeRunReason;
}

/** 组装推演的用户消息（导出供冒烟断言）。 */
export function buildLifeUserMessage(entity: Entity, tuning: TuningService, briefing: LifeBriefing, nowSim: number, ov?: AgentPromptOverride): string {
  const blocks: PromptBlock[] = [];
  const last = entity.flags.lastLifeRunAt;
  const elapsedH = last > 0 ? ((nowSim - last) / 3_600_000).toFixed(1) : null;
  blocks.push(blk('subject', '角色', 'dynamic', `@${entity.profile.handle}（${entity.profile.displayName}）`, 'subject'));
  blocks.push(blk('persona', 'ta 是谁', 'dynamic', briefing.personaText ?? '（无人设文件）', 'persona'));
  if (briefing.guidance) blocks.push(blk('guidance', '剧情引导', 'dynamic', briefing.guidance, 'guidance'));
  const active = (briefing.live.lifeLines ?? []).filter((l) => !l.archived);
  blocks.push(blk('active_lines', '当前生活线', 'dynamic', active.length ? renderLifeLinesWithMeta(active) : '（暂无进行中的事）', 'active_lines'));
  if (briefing.archivedSummaries.length) blocks.push(blk('archived', '已完结的过去', 'dynamic', briefing.archivedSummaries.map((s) => `- ${s}`).join('\n'), 'archived'));
  if (briefing.narrative.length) {
    blocks.push(blk('world_events', '世界正在发生的事', 'dynamic', briefing.narrative.map((n) => `- ${n.title}：${n.text}`).join('\n'), 'world_events'));
  }
  if (briefing.concerns?.length) {
    blocks.push(blk('concerns', '她心里惦记的事', 'dynamic',
      briefing.concerns.map((c) => `- [关于 ${c.target}${c.targetHandle ? `（@${c.targetHandle}）` : ''}]【${c.title}】${c.text}`).join('\n'), 'concerns'));
  }
  const selfText = renderSelfTimeline(briefing.live.selfPosts);
  if (selfText) blocks.push(blk('recent_posts', 'ta 最近发过的', 'dynamic', selfText, 'recent_posts'));
  const windowMs = req<number>(tuning, 'context.recentWindow.simHours') * 3_600_000;
  const eventsText = renderRecentEvents(entity.recentEvents, nowSim, windowMs);
  if (eventsText) blocks.push(blk('recent_events', '最近发生在 ta 身上的', 'dynamic', eventsText, 'recent_events'));
  const plansOwnPosts = lifePlansOwnPosts(entity);
  if (plansOwnPosts && briefing.pendingIntents.length) {
    blocks.push(blk('pending_intents', '现有待发计划', 'dynamic', briefing.pendingIntents.map((i) => `- ${fmtSimTime(i.dueAt)}：${i.note}`).join('\n'), 'pending_intents'));
  }
  blocks.push(blk('now', '现在', 'dynamic', `${fmtSimTime(nowSim)}${elapsedH !== null ? `；距上次推演已过 ${elapsedH} 模拟小时` : '（首次推演）'}`, 'now'));
  blocks.push(blk('instructions', '本次任务', 'static',
    `${(plansOwnPosts ? REASON_TASK : REASON_TASK_NO_PLAN)[briefing.reason]} Keep at most {{maxActiveLines}} threads running at once.`));
  let msg = renderXml(fillPlaceholders(applyPromptOverrides('user', blocks, ov), {
    maxActiveLines: req<number>(tuning, 'life.maxActiveLines'),
  }));
  const cap = req<number>(tuning, 'life.contextCharCap');
  if (msg.length > cap) {
    logger.warn(`生活线推演输入超上下文总闸（${msg.length} > ${cap} 字符），已截尾 @${entity.profile.handle}`);
    msg = msg.slice(0, cap);
  }
  return msg;
}

/** 条目渲染（带 id 与可见性标注——推演工具按 id 指认条目）。 */
function renderLifeLinesWithMeta(lines: LifeLineEntry[]): string {
  return lines
    .map((l) => `- [id=${l.id}${l.visibility === 'private' ? '，private' : ''}] ${renderLifeLines([l]).slice(2)}`)
    .join('\n');
}

// ─── 工具闭集 ───

/** plansOwnPosts=false（半 LLM）时不含 set_intents——能力边界=工具边界，发帖调度归引擎。 */
export function lifeToolDefs(plansOwnPosts = true): ToolDefinition[] {
  const defs = [
    {
      name: 'update_line',
      description:
        "Advance one ongoing thread: rewrite its status narration in full — concrete progress, how it feels, what comes next. A one-line rewrite loses the thread's texture.",
      input_schema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'thread id (from active_lines)' },
          status: { type: 'string', description: 'the new full narration (progress / feelings / what comes next)' },
          affectsMood: { type: 'boolean', description: 'private threads only: whether it currently colors her posting mood' },
        },
        required: ['id', 'status'],
      },
    },
    {
      name: 'open_line',
      description: 'Open a new ongoing thread in her life.',
      input_schema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'new thread id — a short latin identifier for tools to refer to; never shown to readers' },
          title: { type: 'string', description: "what she'd call this affair — a natural short phrase in her own language (this is the name people see); not an identifier" },
          status: { type: 'string', description: 'full narration of where things stand' },
          visibility: { type: 'string', enum: ['public', 'private'] },
        },
        required: ['id', 'title', 'status'],
      },
    },
    {
      name: 'close_line',
      description: 'Close and archive a finished thread (this affair is over).',
      input_schema: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          summary: { type: 'string', description: 'one line — how she will remember it' },
        },
        required: ['id', 'summary'],
      },
    },
    {
      name: 'set_intents',
      description:
        'Replace her upcoming posting plan wholesale. An empty list is valid in a busy stretch — a real person often plans nothing.',
      input_schema: {
        type: 'object',
        properties: {
          intents: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                inHours: { type: 'number', description: 'roughly how many hours from now' },
                note: { type: 'string', description: 'what it is about' },
                lineId: { type: 'string', description: 'which life thread it belongs to (optional)' },
                dmTo: { type: 'string', description: 'optional: an @handle — plan a private message to this person instead of a post (things better said in DMs than on the feed)' },
              },
              required: ['inHours', 'note'],
            },
          },
        },
        required: ['intents'],
      },
    },
    {
      name: 'adjust_schedule',
      description:
        'Temporarily override her daily activity rhythm (crunch nights, sick days…). Reverts to her normal schedule automatically when it expires.',
      input_schema: {
        type: 'object',
        properties: {
          activeHours: { type: 'array', items: { type: 'number' }, description: '24 values 0..1, from midnight' },
          untilInHours: { type: 'number', description: 'how many hours this override lasts' },
        },
        required: ['activeHours', 'untilInHours'],
      },
    },
    {
      name: 'link_media',
      description:
        'Link material to a thread (finished photos, the venue…). Get numbered candidates with search_media first, then link by number n.',
      input_schema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'thread id' },
          items: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                n: { type: 'number', description: 'candidate number from search_media' },
                note: { type: 'string', description: 'what the material is' },
              },
              required: ['n'],
            },
          },
        },
        required: ['id', 'items'],
      },
    },
    searchMedia,
  ];
  return plansOwnPosts ? defs : defs.filter((d) => d.name !== 'set_intents');
}

/** 推演工具执行器：写操作即时落 store/entity，并累积操作摘要供审计。 */
function createLifeExecutor(
  store: NpcStateStore,
  api: ApiClient,
  tuning: TuningService,
  entity: Entity,
  nowSim: number,
  applied: string[],
  media?: Pick<MediaToolOptions, 'vision' | 'directVision'>,
): ToolExecutor {
  const uid = entity.profile.userId;
  const maxActive = req<number>(tuning, 'life.maxActiveLines');
  // 搜素材走共享媒体执行器（整形编号候选，编号→URL 映射在会话侧），link_media 按编号解析
  const mediaSession = new MediaSession();
  const mediaExec = createMediaToolExecutor(api, tuning, mediaSession, { store, uid, ...(media ?? {}) });
  async function execute(name: string, input: Record<string, unknown>, toolCtx: ToolContext): Promise<ToolResult> {
    try {
      switch (name) {
        case 'update_line': {
          const id = String(input.id ?? '');
          const cur = store.listLifeLines(uid).find((l) => l.id === id);
          if (!cur) return JSON.stringify({ error: `没有进行中的条目 id=${id}` });
          const next: LifeLineEntry = {
            ...cur,
            status: String(input.status ?? cur.status),
            updatedAt: nowSim,
            ...(typeof input.affectsMood === 'boolean' && cur.visibility === 'private' ? { affectsMood: input.affectsMood } : {}),
          };
          store.upsertLifeLine(uid, next);
          applied.push(`推进「${cur.title}」`);
          return JSON.stringify({ ok: true });
        }
        case 'open_line': {
          const activeCount = store.listLifeLines(uid).length;
          if (activeCount >= maxActive) return JSON.stringify({ error: `进行中的事已达上限 ${maxActive} 条，先 close_line 归档` });
          const id = String(input.id ?? '').trim();
          const title = String(input.title ?? '').trim();
          const status = String(input.status ?? '').trim();
          if (!id || !title || !status) return JSON.stringify({ error: 'id/title/status 均必填' });
          store.upsertLifeLine(uid, {
            id, title, status,
            startedAt: nowSim, updatedAt: nowSim,
            visibility: input.visibility === 'private' ? 'private' : 'public',
          });
          applied.push(`新开「${title}」`);
          return JSON.stringify({ ok: true });
        }
        case 'close_line': {
          const id = String(input.id ?? '');
          const cur = store.listLifeLines(uid).find((l) => l.id === id);
          if (!cur) return JSON.stringify({ error: `没有进行中的条目 id=${id}` });
          store.upsertLifeLine(uid, {
            ...cur, updatedAt: nowSim,
            archived: true, archivedAt: nowSim,
            archiveSummary: String(input.summary ?? cur.title),
          });
          applied.push(`完结「${cur.title}」`);
          return JSON.stringify({ ok: true });
        }
        case 'set_intents': {
          const items = Array.isArray(input.intents) ? (input.intents as Array<Record<string, unknown>>) : [];
          // 整体替换：现有待发全部标 skipped（她改主意了），再落新计划。
          for (const old of store.listIntents(uid)) store.setIntentStatus(uid, old.id, 'skipped');
          let n = 0;
          for (const it of items) {
            const inHours = Number(it.inHours);
            const note = String(it.note ?? '').trim();
            if (!Number.isFinite(inHours) || !note) continue;
            n++;
            store.upsertIntent(uid, {
              id: `${nowSim}-${n}`,
              dueAt: nowSim + inHours * 3_600_000,
              note,
              ...(typeof it.lineId === 'string' && it.lineId ? { lineId: it.lineId } : {}),
              ...(typeof it.dmTo === 'string' && it.dmTo.trim() ? { dmTo: it.dmTo.trim().replace(/^@/, '') } : {}),
              status: 'pending',
              createdAt: nowSim,
            });
          }
          applied.push(`重排发帖计划 ${n} 条`);
          return JSON.stringify({ ok: true, scheduled: n });
        }
        case 'adjust_schedule': {
          const hours = Array.isArray(input.activeHours) ? (input.activeHours as number[]) : [];
          const untilH = Number(input.untilInHours);
          if (hours.length !== 24 || !Number.isFinite(untilH) || untilH <= 0) {
            return JSON.stringify({ error: 'activeHours 须 24 个数、untilInHours 须为正数' });
          }
          entity.scheduleOverride = {
            activeHours: hours.map((h) => Math.max(0, Math.min(1, Number(h) || 0))),
            until: nowSim + untilH * 3_600_000,
          };
          applied.push(`临时改作息（${untilH} 小时）`);
          return JSON.stringify({ ok: true });
        }
        case 'link_media': {
          const id = String(input.id ?? '');
          const cur = store.listLifeLines(uid).find((l) => l.id === id);
          if (!cur) return JSON.stringify({ error: `没有进行中的条目 id=${id}` });
          const items: LifeMediaRef[] = [];
          for (const x of Array.isArray(input.items) ? (input.items as Array<Record<string, unknown>>) : []) {
            const note = typeof x.note === 'string' && x.note ? x.note : undefined;
            if (Number.isFinite(Number(x.n))) {
              const cand = mediaSession.get(Number(x.n));
              if (!cand) continue;
              items.push({
                ...(cand.url ? { url: cand.url } : {}),
                ...(cand.mediaId ? { mediaId: cand.mediaId } : {}),
                note: note ?? cand.label,
              });
              // alt 沉淀（§6.4 时机之二=关联生活线）：已入库且还没沉淀过的看一次图写回；外链素材等入库时再沉淀
              if (cand.mediaId && !cand.alt && media?.vision?.enabled() && toolCtx.token) {
                void media.vision.sedimentAlt(toolCtx.token, cand.mediaId, cand.preview ?? '', cand.caption);
              }
            } else if (typeof x.url === 'string' && x.url) {
              // 备选：控制口/老日志里的直接 URL 仍收
              items.push({ url: x.url, ...(note ? { note } : {}) });
            }
          }
          if (!items.length) return JSON.stringify({ error: 'items 为空或编号无效（先用 search_media 拿候选）' });
          store.upsertLifeLine(uid, { ...cur, media: [...(cur.media ?? []), ...items], updatedAt: nowSim });
          applied.push(`「${cur.title}」关联素材 ${items.length} 个`);
          return JSON.stringify({ ok: true });
        }
        case 'search_media':
          return mediaExec.execute(name, input, toolCtx);
        default:
          return JSON.stringify({ error: `Unknown tool: ${name}` });
      }
    } catch (err) {
      return JSON.stringify({ error: String(err) });
    }
  }
  return { definitions: lifeToolDefs(lifePlansOwnPosts(entity)), execute };
}

/** 跑一次生活线推演。写操作在循环内即时落库；返回完整回放材料（审计用）。 */
export async function runLifeSimulation(
  provider: LLMProvider,
  model: string,
  scheduler: LLMScheduler,
  tuning: TuningService,
  store: NpcStateStore,
  api: ApiClient,
  entity: Entity,
  briefing: LifeBriefing,
  nowSim: number,
  media?: Pick<MediaToolOptions, 'vision' | 'directVision'>,
  ov?: AgentPromptOverride,
): Promise<LifeRunResult> {
  const applied: string[] = [];
  const eff = ov ?? (tuning.worldId ? resolveAgentOverride(tuning.root, tuning.worldId, 'life') : undefined);
  const sysParams = {
    contentLanguage: resolveContentLanguage(tuning.root, tuning.worldId ?? '', entity.profile.language),
    plansOwnPosts: lifePlansOwnPosts(entity),
  };
  const executor = createLifeExecutor(store, api, tuning, entity, nowSim, applied, media);
  const runtime = new AgentRuntime(provider, { ...executor, definitions: applyToolOverrides(executor.definitions, eff) });
  const userMessage = buildLifeUserMessage(entity, tuning, briefing, nowSim, eff);
  const res = await scheduler.enqueue('normal', `Life:${entity.profile.handle}`, () =>
    runtime.run({
      systemPrompt: buildLifeSystem(sysParams, eff),
      userMessage,
      toolContext: { token: entity.auth?.token ?? '', adminToken: '', userId: entity.profile.userId, handle: entity.profile.handle },
      model,
      maxSteps: req<number>(tuning, 'life.maxSteps'),
      maxTokens: req<number>(tuning, 'life.maxOutputTokens'),
    }),
  );
  return {
    summary: res.finalText || applied.join('；') || '（无操作）',
    toolCalls: res.log.filter((e) => e.role === 'tool').length,
    applied,
    log: res.log,
    userMessage,
  };
}
