import type { LifeIntent } from '@socialsim/shared';
import type { Entity } from '../ecs/types.js';
import type { ApiClient } from '../api-client.js';
import type { LlmResolver } from '../llm/registry.js';
import type { LLMScheduler } from '../llm/scheduler.js';
import type { TuningService } from '../tuning/tuning-service.js';
import type { TraceSink } from '../trace/trace-sink.js';
import type { NpcStateStore } from '../state/npc-state-store.js';
import type { StatusWritebackQueue } from './status-writeback-queue.js';
import type { ToolDefinition } from '../llm/types.js';
import type { ToolExecutor } from '../llm/tools.js';
import { AgentRuntime } from '../llm/agent-runtime.js';
import { fmtSimDateTime } from '../llm/tools.js';
import { WorldView } from './sm/world-view.js';
import { runContextAssembly } from '../agents/ca.js';
import { buildPersonaPrompt, readCharacterProfile, type PromptTarget } from '../prompt/persona-prompt.js';
import { dossierFor } from '../state/player-profile.js';
import { assembleLiveContext } from '../prompt/live-context.js';
import { resolveAgentOverride } from '../prompt/agent-prompt-config.js';
import { blk, renderXml, applyPromptOverrides, applyToolOverrides, type PromptBlock } from '../prompt/blocks.js';
import { applyInteraction } from './sm/relationship.js';
import { recordNpcEvent } from './status-writeback-queue.js';
import { req } from './sm/util.js';
import { logger } from '../logger.js';

/**
 * 私聊回合（设计 docs/m5-behavior-parity.md §4）：一次"她打开私信框"——上下文=人设卡（含数值/关系/
 * 生活线，走既有下行桥）+ 会话历史全量 + CA 备料（双人旧往来等窗口外增量）；工具=send_dm（可连发几条，
 * 像真人发消息）/ decline（已读不回也是合法产出）。半 LLM 与纯 LLM 共用本回合——时机判断在 DmInbox
 * （半 LLM=状态机判、纯 LLM=按她作息挑自然时刻），内容层的"这条不好回"两档都可放弃（宁缺毋滥）。
 * 被动应答与主动私聊（意向 dmTo 到点）同一实现，差别只在任务块与要不要先建会话。
 * 后果：Status 回写（私下说开的事比公开互动更该动数值）+ 关系累积 + 近身事件；审计 kind='dm_round'。
 */

export const DM_MECHANICS = `This is you in a private conversation on your phone. The transcript
above is the whole thread with this person — only the two of you see it.
You may send several short messages in a row (call send_dm once per
message, the way people actually text), or decline with a one-line
reason — leaving someone on read is a thing real people do. Nothing
outside tool calls is ever seen. DMs are casual and unpolished compared
to your public posts. When you have said what you wanted (or decided
not to), stop.`;

const sendDm: ToolDefinition = {
  name: 'send_dm',
  description:
    'Send one private message in this conversation. Call it once per message — several short messages in a row read more natural than one long block. content: the message text.',
  input_schema: { type: 'object', properties: { content: { type: 'string' } }, required: ['content'] },
};

const declineDm: ToolDefinition = {
  name: 'decline',
  description:
    "End this DM round without sending anything — leave it on read. A normal outcome when you have nothing to say, are not in the mood, or would rather deal with it later. reason: one line, in character.",
  input_schema: { type: 'object', properties: { reason: { type: 'string' } }, required: ['reason'] },
};

export function dmToolDefs(): ToolDefinition[] {
  return [sendDm, declineDm];
}

/** DmInbox 送来的唤起（收到私信）。 */
export interface DmWake {
  conversationId: number;
  otherId: string;
  otherHandle: string;
  otherName?: string;
  /** 'request' = 消息请求（陌生人来信）——她打开即收下（accept）再看。 */
  state?: string;
}

/** 回合需要的最小运行上下文（DmInbox / 意向闹钟处从 EngineCtx 摘）。 */
export interface DmCtx {
  simNow: number;
  statusQueue: StatusWritebackQueue | null;
  log: (m: string) => void;
}

export interface DmOutcome {
  sent: string[];
  declined?: string;
}

interface DmMessageRow {
  id: number;
  sender: { id: number | string; handle?: string; displayName?: string };
  content: string;
  media?: unknown[];
  deleted?: boolean;
  createdAt: number;
}

export class DmRoundRunner {
  private inflight = new Set<string>();
  private readonly view: WorldView;

  constructor(
    private llm: LlmResolver,
    private scheduler: LLMScheduler,
    private tuning: TuningService,
    private trace: TraceSink,
    private store: NpcStateStore,
    private api: ApiClient,
    private dataDir: string,
    private adminToken: string,
  ) {
    this.view = new WorldView(api, store);
  }

  /** 收到私信的唤起（DmInbox 到点调用）：异步跑，不阻塞 tick。 */
  fireReply(entity: Entity, ctx: DmCtx, wake: DmWake): void {
    if (this.inflight.has(entity.profile.userId) || entity.flags.agentBusy) return;
    this.inflight.add(entity.profile.userId);
    void this.runRound(entity, ctx, { kind: 'reply', wake })
      .catch((err) => logger.error(`私聊回合失败 @${entity.profile.handle}:`, err))
      .finally(() => this.inflight.delete(entity.profile.userId));
  }

  /** 主动私聊的意向到点（"私下找 X 把话说开"）。 */
  maybeRunProactive(entity: Entity, intent: LifeIntent, ctx: DmCtx): void {
    if (this.inflight.has(entity.profile.userId) || entity.flags.agentBusy) return;
    this.inflight.add(entity.profile.userId);
    void this.runRound(entity, ctx, { kind: 'proactive', intent })
      .catch((err) => logger.error(`主动私聊失败 @${entity.profile.handle}:`, err))
      .finally(() => this.inflight.delete(entity.profile.userId));
  }

  /** 跑一个私聊回合（导出可等待，冒烟用）。 */
  async runRound(
    entity: Entity,
    ctx: DmCtx,
    trigger: { kind: 'reply'; wake: DmWake } | { kind: 'proactive'; intent: LifeIntent },
  ): Promise<DmOutcome | null> {
    const rp = this.llm.resolve('rp');
    const worldId = this.tuning.worldId;
    const token = entity.auth?.token;
    if (!rp || !worldId || !token) return null;
    entity.flags.agentBusy = true;
    const uid = entity.profile.userId;
    const handle = entity.profile.handle;
    try {
      // ── 会话定位：被动=送来的会话；主动=解析对方并建/取会话（对方查无此人则意向作废）──
      let wake: DmWake;
      if (trigger.kind === 'reply') {
        wake = trigger.wake;
        if (wake.state === 'request') {
          try { await this.api.acceptConversation(token, wake.conversationId); } catch { /* 已接受过 */ }
        }
      } else {
        const dmTo = trigger.intent.dmTo!;
        let other: { id: string; handle: string; displayName?: string } | null = null;
        try {
          const res = (await this.api.getUserByHandle(dmTo, token)) as { user?: { id: number | string; handle: string; displayName?: string } };
          if (res.user?.id !== undefined) other = { id: String(res.user.id), handle: res.user.handle, ...(res.user.displayName ? { displayName: res.user.displayName } : {}) };
        } catch { /* 查无此人 */ }
        if (!other) {
          this.store.setIntentStatus(uid, trigger.intent.id, 'skipped');
          ctx.log(`私聊意向作废 @${handle}：找不到 @${dmTo}`);
          return null;
        }
        const { conversation } = await this.api.createConversation(token, other.id);
        wake = { conversationId: Number(conversation.id), otherId: other.id, otherHandle: other.handle, ...(other.displayName ? { otherName: other.displayName } : {}) };
      }

      const otherWho = wake.otherName ? `${wake.otherName} (@${wake.otherHandle})` : `@${wake.otherHandle}`;

      // ── 会话历史全量（封顶 dm.historyMaxMessages，游标新→旧翻页后转时间序）──
      const cap = req<number>(this.tuning, 'dm.historyMaxMessages');
      const rows: DmMessageRow[] = [];
      let cursor: string | undefined;
      while (rows.length < cap) {
        const page = await this.api.listMessages(token, wake.conversationId, Math.min(30, cap - rows.length), cursor);
        rows.push(...((page.items ?? []) as DmMessageRow[]));
        if (!page.nextCursor) break;
        cursor = page.nextCursor;
      }
      rows.reverse();
      const transcript = rows.length
        ? rows
            .map((m) => {
              const mine = String(m.sender.id) === uid;
              const who = mine ? '你' : otherWho;
              const body = m.deleted ? '（已撤回）' : m.content || (m.media?.length ? '（图片）' : '');
              return `[${fmtSimDateTime(m.createdAt)}] ${who}：${body}`;
            })
            .join('\n')
        : '（你们之间还没有聊过）';
      const theirLatest = [...rows].reverse().find((m) => String(m.sender.id) !== uid);

      // ── 任务与近期窗口（人设卡走既有下行桥；genre='私信' 让例帖库的私信组排最前）──
      const task = trigger.kind === 'reply'
        ? `${otherWho} sent you new DMs (full transcript in your message). Read and respond the way you would in private — or leave it on read.`
        : `Your own plan is due: you meant to message ${otherWho} privately about 「${trigger.intent.note}」. Open with it if you still want to — changing your mind is fine too.`;
      const live = await assembleLiveContext(
        {
          api: this.api,
          postById: (id) => this.view.postById(id),
          threadReplies: (rootId, limit) => this.view.threadReplies(rootId, limit),
        },
        entity, this.tuning, ctx.simNow, undefined,
      );
      live.lifeLines = this.store.listLifeLines(uid);

      // CA 备料（同 RP 回合姿势：档案员翻窗口之外的增量——双人旧往来对私聊尤其要紧）。
      // 对方有玩家档案则随简报入 CA（她私下认不认识你，按层级与关系证据由 CA 筛，m5-player-presence.md §2.3）。
      let material = '';
      const caRes = this.llm.resolve('ca');
      if (caRes) {
        const dossier = dossierFor(this.dataDir, worldId, wake.otherHandle, wake.otherName);
        try {
          const r = await runContextAssembly(caRes.provider, caRes.model, this.scheduler, this.api, this.adminToken, this.tuning, this.store, {
            entity,
            personaText: readCharacterProfile(this.dataDir, worldId, handle),
            live,
            taskDetail: `${task}${theirLatest ? ` Their latest: 「${theirLatest.content}」` : ''}`,
            ...(dossier ? { counterpartDossier: dossier } : {}),
            counterpartFamiliarity: entity.relationships.get(wake.otherId)?.salience ?? 0,
          }, { trace: this.trace, simNow: ctx.simNow });
          material = r.material;
        } catch (err) {
          ctx.log(`CA 备料失败 @${handle}（私聊回合继续无料跑）：${String(err)}`);
        }
      }

      const target: PromptTarget = { userId: wake.otherId, handle: wake.otherHandle, ...(wake.otherName ? { displayName: wake.otherName } : {}) };
      const prompt = buildPersonaPrompt(this.dataDir, worldId, entity, task, this.tuning, target, { live, genre: '私信' });

      // ── 工具循环 ──
      const ov = resolveAgentOverride(this.dataDir, worldId, 'dm_round');
      const outcome: DmOutcome = { sent: [] };
      const maxMsgs = req<number>(this.tuning, 'dm.maxMessagesPerRound');
      const executor: ToolExecutor = {
        definitions: applyToolOverrides(dmToolDefs(), ov),
        execute: async (name, input) => {
          try {
            if (name === 'send_dm') {
              const content = String(input.content ?? '').trim();
              if (!content) return JSON.stringify({ error: 'content 必填' });
              if (outcome.sent.length >= maxMsgs) return JSON.stringify({ error: `这轮说得够多了（${maxMsgs} 条）——收个尾吧` });
              await this.api.sendMessage(token, wake.conversationId, content);
              outcome.sent.push(content);
              return JSON.stringify({ ok: true, sent: outcome.sent.length });
            }
            if (name === 'decline') {
              outcome.declined = String(input.reason ?? '').trim() || '（未说明）';
              return JSON.stringify({ ok: true });
            }
            return JSON.stringify({ error: `Unknown tool: ${name}` });
          } catch (err) {
            return JSON.stringify({ error: String(err) });
          }
        },
      };
      const blocks: PromptBlock[] = [];
      if (material.trim()) blocks.push(blk('context_material', '备料', 'dynamic', material.trim(), 'context_material'));
      blocks.push(blk('conversation', '会话记录', 'dynamic', transcript, 'conversation'));
      blocks.push(blk('mechanics', '私聊玩法', 'static', DM_MECHANICS, 'mechanics'));
      const runtime = new AgentRuntime(rp.provider, executor);
      const res = await runtime.run({
        systemPrompt: prompt.system,
        userMessage: renderXml(applyPromptOverrides('user', blocks, ov)),
        toolContext: { token, adminToken: this.adminToken, userId: uid, handle },
        model: rp.model,
        maxSteps: req<number>(this.tuning, 'dm.maxSteps'),
        maxTokens: req<number>(this.tuning, 'context.rp.maxOutputTokens'),
      });

      // ── 后果：已读回执 + 关系累积 + 近身事件/Status 批（私聊比公开互动更该动数值：forStatus=true）──
      if (trigger.kind === 'reply') {
        try { await this.api.markConversationRead(token, wake.conversationId); } catch { /* 下轮扫会重试 */ }
        recordNpcEvent(entity, {
          kind: 'dm_received',
          simTime: ctx.simNow,
          description: `${otherWho} 私信了你${theirLatest ? `：「${theirLatest.content}」` : ''}`,
          fromUserId: wake.otherId,
          fromHandle: wake.otherHandle,
        }, ctx.statusQueue, this.tuning, true);
      }
      if (outcome.sent.length) {
        applyInteraction(entity, wake.otherId, 'replied', ctx.simNow, this.tuning);
        recordNpcEvent(entity, {
          kind: 'own_dm_sent',
          simTime: ctx.simNow,
          description: `你私信了 ${otherWho}：「${outcome.sent.join(' / ')}」`,
          fromUserId: wake.otherId,
          fromHandle: wake.otherHandle,
        }, ctx.statusQueue, this.tuning, true);
        ctx.log(`✉️ ${entity.profile.displayName} 私信回了 ${otherWho}（${outcome.sent.length} 条）`);
      } else if (outcome.declined) {
        ctx.log(`🙊 ${entity.profile.displayName} 已读不回 ${otherWho}：${outcome.declined}`);
      }
      if (trigger.kind === 'proactive') {
        this.store.setIntentStatus(uid, trigger.intent.id, outcome.sent.length ? 'done' : 'skipped');
      }

      this.trace.emitAgentLog({
        at: Date.now(),
        simTime: ctx.simNow,
        kind: 'dm_round',
        taskLabel: `DM:@${handle} ↔ @${wake.otherHandle}`,
        summary: outcome.sent.length ? `私聊回了 ${outcome.sent.length} 条` : `已读不回：${outcome.declined ?? '（无操作）'}`,
        detail: JSON.stringify({ trigger: trigger.kind, conversationId: wake.conversationId, transcript, log: res.log, sent: outcome.sent, declined: outcome.declined ?? null }),
      });
      return outcome;
    } finally {
      entity.flags.agentBusy = false;
    }
  }
}
