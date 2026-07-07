import type { AgentPromptOverride, LifeIntent, LifeLineEntry, LifeMediaRef, NarrativeEvent } from '@socialsim/shared';
import type { LLMProvider, ToolDefinition } from '../llm/types.js';
import type { LLMScheduler } from '../llm/scheduler.js';
import type { TuningService } from '../tuning/tuning-service.js';
import type { ApiClient } from '../api-client.js';
import type { Entity } from '../ecs/types.js';
import type { NpcStateStore } from '../state/npc-state-store.js';
import { blk, renderStream, applyPromptOverrides, applyToolOverrides, type PromptBlock } from '../prompt/blocks.js';
import { resolveAgentOverride } from '../prompt/agent-prompt-config.js';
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
  first: '这是她的生活线第一次建立：按人设、剧情引导和她已发过的帖，把她"现在的日子"立起来（几条进行中的事），再排接下来的发帖意向。',
  cadence: '例行推进：从上次推演到现在过了下面标注的时长，把她的日子按流逝的时间往前过，再重排接下来的发帖意向。',
  stale: '她马上要发帖了，但生活线已经太久没推进：先把日子过到现在，再重排发帖意向。',
  gap: '模拟中断了一段时间（时长见下），把这段日子一次性过完——该完结的完结、该发生的发生，再重排接下来的发帖意向。',
  manual: '作者手动触发了一次推演：把她的日子按流逝的时间往前过，并重排发帖意向。',
};

/** 生活推演系统提示词块（设计 §2）。 */
function lifeSystemBlocks(): PromptBlock[] {
  return [
    blk('sys.role', '角色', 'static', `你在维护一个社交平台角色的"线下生活"——她现实里正在忙什么。按人设、剧情引导、正在发生的事和她最近的经历，把她的日子往前推：`),
    blk('sys.tools', '工具说明', 'static', `- update_line 推进进行中的事：改写现状叙述（进展到哪、她的感受、接下来预期），写满写具体，不许一句话糊弄；
- 自然完结的事用 close_line 归档（附一行总结）；有新的事自然开始就 open_line（别超过给定的同时进行上限）；
- set_intents 排她接下来这段时间的发帖计划（几条、大约几小时后、想聊什么、绑哪条线）。会整体替换她现有的待发计划；忙碌期可以少排甚至不排；
- 生活需要时 adjust_schedule 临时改作息（如赶工通宵）；用 search_media 搜素材、link_media 关联到条目（如"成品照"）。`),
    blk('sys.narrative', '叙事纪律', 'static', `标注 private 的事照常维护，但那是她不公开的部分。"世界正在发生的事"只能以她可能听说/亲历的方式影响她的日子——用她的视角转述进条目，别照抄原文。
一切推进要与流逝的时间相称：过了多久，日子就过了多久。最后用两三句话总结这次推进。`),
  ];
}

/** 拼生活推演系统提示词（静态块按行连接，与旧单串逐字节一致）。 */
export function buildLifeSystem(ov?: AgentPromptOverride): string {
  return renderStream(applyPromptOverrides('system', lifeSystemBlocks(), ov), { sep: '\n' });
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
  /** 她现有的待发意向（让推演知道已排了什么）。 */
  pendingIntents: LifeIntent[];
  reason: LifeRunReason;
}

/** 组装推演的用户消息（导出供冒烟断言）。 */
export function buildLifeUserMessage(entity: Entity, tuning: TuningService, briefing: LifeBriefing, nowSim: number, ov?: AgentPromptOverride): string {
  const blocks: PromptBlock[] = [];
  const last = entity.flags.lastLifeRunAt;
  const elapsedH = last > 0 ? ((nowSim - last) / 3_600_000).toFixed(1) : null;
  blocks.push(blk('data.who', '角色', 'dynamic', `【角色】@${entity.profile.handle}(${entity.profile.displayName})`));
  blocks.push(blk('data.character', 'ta 是谁', 'dynamic', `【ta 是谁】\n${briefing.personaText ?? '（无人设文件）'}`));
  if (briefing.guidance) blocks.push(blk('data.guidance', '剧情引导', 'dynamic', `【作者的剧情引导（走向须符合）】\n${briefing.guidance}`));
  const active = (briefing.live.lifeLines ?? []).filter((l) => !l.archived);
  blocks.push(blk('data.activeLines', '当前生活线', 'dynamic', `【当前生活线（进行中${active.length ? '' : '：暂无'}）】${active.length ? `\n${renderLifeLinesWithMeta(active)}` : ''}`));
  if (briefing.archivedSummaries.length) blocks.push(blk('data.archived', '已完结的过去', 'dynamic', `【已完结的过去】\n${briefing.archivedSummaries.map((s) => `- ${s}`).join('\n')}`));
  if (briefing.narrative.length) {
    blocks.push(blk('data.narrative', '世界正在发生的事', 'dynamic', `【世界正在发生的事（她可能听说的）】\n${briefing.narrative.map((n) => `- ${n.title}：${n.text}`).join('\n')}`));
  }
  const selfText = renderSelfTimeline(briefing.live.selfPosts);
  if (selfText) blocks.push(blk('data.selfPosts', 'ta 最近发过的', 'dynamic', `【ta 最近发过的】\n${selfText}`));
  const windowMs = req<number>(tuning, 'context.recentWindow.simHours') * 3_600_000;
  const eventsText = renderRecentEvents(entity.recentEvents, nowSim, windowMs);
  if (eventsText) blocks.push(blk('data.recentEvents', '最近发生在 ta 身上的', 'dynamic', `【最近发生在 ta 身上的】\n${eventsText}`));
  if (briefing.pendingIntents.length) {
    blocks.push(blk('data.pendingIntents', '现有待发计划', 'dynamic', `【ta 现有的待发计划（set_intents 会整体替换它）】\n${briefing.pendingIntents.map((i) => `- ${fmtSimTime(i.dueAt)}：${i.note}`).join('\n')}`));
  }
  blocks.push(blk('data.now', '现在', 'dynamic', `【现在】${fmtSimTime(nowSim)}${elapsedH !== null ? `；距上次推演已过 ${elapsedH} 模拟小时` : '（首次推演）'}`));
  blocks.push(blk('instr.task', '本次任务', 'static', `【本次任务】${REASON_TASK[briefing.reason]}同时进行的事上限 ${req<number>(tuning, 'life.maxActiveLines')} 条。`));
  let msg = renderStream(applyPromptOverrides('user', blocks, ov));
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

function lifeToolDefs(): ToolDefinition[] {
  return [
    {
      name: 'update_line',
      description: '推进一条进行中的事：整段改写它的现状叙述（写满写具体）。',
      input_schema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '条目 id' },
          status: { type: 'string', description: '新的现状叙述（进展/感受/接下来预期）' },
          affectsMood: { type: 'boolean', description: '仅私密条目：当前是否正影响她的情绪表达（影响则它会隐约进入她的发帖状态）' },
        },
        required: ['id', 'status'],
      },
    },
    {
      name: 'open_line',
      description: '开一条新的"进行中的事"。',
      input_schema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '新条目 id（短英文/拼音标识）' },
          title: { type: 'string' },
          status: { type: 'string', description: '现状叙述（写满）' },
          visibility: { type: 'string', enum: ['public', 'private'] },
        },
        required: ['id', 'title', 'status'],
      },
    },
    {
      name: 'close_line',
      description: '完结并归档一条事（这事结束了）。',
      input_schema: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          summary: { type: 'string', description: '一行总结（她记忆里这件事的样子）' },
        },
        required: ['id', 'summary'],
      },
    },
    {
      name: 'set_intents',
      description: '重排她接下来的发帖计划（整体替换现有待发计划）。忙碌期可传空数组。',
      input_schema: {
        type: 'object',
        properties: {
          intents: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                inHours: { type: 'number', description: '大约几小时后发' },
                note: { type: 'string', description: '想聊什么' },
                lineId: { type: 'string', description: '绑哪条生活线（可省）' },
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
      description: '临时改写作息（如赶工通宵、生病早睡），到期自动恢复平时作息。',
      input_schema: {
        type: 'object',
        properties: {
          activeHours: { type: 'array', items: { type: 'number' }, description: '24 个 0..1 的活跃强度（0点起）' },
          untilInHours: { type: 'number', description: '这套作息维持大约几小时' },
        },
        required: ['activeHours', 'untilInHours'],
      },
    },
    {
      name: 'link_media',
      description: '给一条事关联素材（先用 search_media 拿编号候选，再用编号 n 关联）。',
      input_schema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '条目 id' },
          items: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                n: { type: 'number', description: 'search_media 返回的候选编号' },
                note: { type: 'string', description: '这素材是什么' },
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
  return { definitions: lifeToolDefs(), execute };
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
  const executor = createLifeExecutor(store, api, tuning, entity, nowSim, applied, media);
  const runtime = new AgentRuntime(provider, { ...executor, definitions: applyToolOverrides(executor.definitions, eff) });
  const userMessage = buildLifeUserMessage(entity, tuning, briefing, nowSim, eff);
  const res = await scheduler.enqueue('normal', `Life:${entity.profile.handle}`, () =>
    runtime.run({
      systemPrompt: buildLifeSystem(eff),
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
