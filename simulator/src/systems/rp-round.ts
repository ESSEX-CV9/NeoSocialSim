import type { LifeIntent, StatusEvent } from '@socialsim/shared';
import type { ApiClient } from '../api-client.js';
import type { Entity } from '../ecs/types.js';
import type { LlmResolver } from '../llm/registry.js';
import type { LLMScheduler } from '../llm/scheduler.js';
import type { TuningService } from '../tuning/tuning-service.js';
import type { TraceSink } from '../trace/trace-sink.js';
import type { NpcStateStore } from '../state/npc-state-store.js';
import type { ToolDefinition } from '../llm/types.js';
import type { ToolExecutor } from '../llm/tools.js';
import { AgentRuntime } from '../llm/agent-runtime.js';
import { assembleLiveContext } from '../prompt/live-context.js';
import { buildPersonaPrompt, readCharacterProfile, type PromptTarget } from '../prompt/persona-prompt.js';
import { runContextAssembly } from '../agents/ca.js';
import { commitPost } from './sm/commit.js';
import { doLike } from './sm/reply.js';
import { energyCosts, resetBoredom, spendEnergy } from './sm/mood.js';
import { recordNpcEvent } from './status-writeback-queue.js';
import type { EngineCtx } from './sm/engine-ctx.js';
import type { WorldPost } from './sm/world-view.js';
import { req } from './sm/util.js';
import { logger } from '../logger.js';

/**
 * 纯 LLM 的 RP 回合（设计 docs/llm-layer/m5-context-assembly.md §3.1/§4）：她本人上线的一个回合——
 * 读上下文、决定发/回/不理、写、顺手赞、顺手改自己的计划。触发只有两路：
 * - 意向闹钟：她自己排的发帖计划到点（引擎是闹钟，不是决策者）；
 * - 事件送达：收到非模板的回复/引用，即时唤起（闸门只看频率与预算，不看内容——引擎是送信员不是把关人）。
 * 「不回应」（decline）是合法产出。发布本阶段为"写完即发"（commitPost 落地链复用）；
 * 自定精确发布时刻属内容分层片。每个回合完整落 gm_agent_log（kind='rp_round'）供回放。
 */

export type RoundTrigger =
  | { kind: 'intent'; intent: LifeIntent }
  | { kind: 'react'; ev: StatusEvent; parent: WorldPost };

interface RoundOutcome {
  submitted?: string;
  postId?: string;
  declined?: string;
  likes: number;
  intentsAdded: number;
}

const ROUND_MECHANICS =
  '这一回合你可以：submit_post 把想发的写出来发出去（一回合至多一条）；decline 不发/不回应（说下原因）；' +
  'add_intent 往自己的计划里加一条"晚点再发"；like_post 顺手给看到的帖点个赞。做完就停。';

function roundToolDefs(): ToolDefinition[] {
  return [
    {
      name: 'submit_post',
      description: '把写好的内容发出去（发帖/回复由本回合的任务决定）。一回合至多一条。',
      input_schema: {
        type: 'object',
        properties: { content: { type: 'string', description: '正文（≤280 字）' } },
        required: ['content'],
      },
    },
    {
      name: 'decline',
      description: '这次不发/不回应。',
      input_schema: { type: 'object', properties: { reason: { type: 'string', description: '为什么不（一句话）' } } },
    },
    {
      name: 'add_intent',
      description: '往自己的发帖计划里加一条（如"这事晚点再发条跟进"）。',
      input_schema: {
        type: 'object',
        properties: {
          inHours: { type: 'number', description: '大约几小时后' },
          note: { type: 'string', description: '想聊什么' },
          lineId: { type: 'string', description: '绑哪条生活线（可省）' },
        },
        required: ['inHours', 'note'],
      },
    },
    {
      name: 'like_post',
      description: '给某条帖点赞（postId 来自上下文里看到的帖）。',
      input_schema: { type: 'object', properties: { postId: { type: 'string' } }, required: ['postId'] },
    },
  ];
}

export class RpRoundRunner {
  private inflight = new Set<string>();

  constructor(
    private llm: LlmResolver,
    private scheduler: LLMScheduler,
    private tuning: TuningService,
    private trace: TraceSink,
    private store: NpcStateStore,
    private api: ApiClient,
    private dataDir: string,
    private adminToken: string,
  ) {}

  /** 意向到点：异步唤起回合（不阻塞 tick）。 */
  maybeRunIntent(entity: Entity, intent: LifeIntent, ctx: EngineCtx): void {
    this.fire(entity, ctx, { kind: 'intent', intent });
  }

  /**
   * 事件送达唤起（收到非模板回复/引用时调用）。闸门内容盲：只看距上次事件回合的模拟时间间隔
   * （life.rpRound.reactMinIntervalSimMin）——被拦下的事件仍在近身事件里，下个回合她照样看得到。
   */
  maybeRunReact(entity: Entity, ev: StatusEvent, parent: WorldPost, ctx: EngineCtx): void {
    // 回合占线先判：被丢弃的唤起不消耗频率闸窗口（事件已在近身流水里，下个回合她照样看得到）
    if (this.inflight.has(entity.profile.userId) || entity.flags.agentBusy) return;
    const minMs = req<number>(this.tuning, 'life.rpRound.reactMinIntervalSimMin') * 60_000;
    if (ctx.simNow - entity.flags.lastRpReactAt < minMs) return;
    entity.flags.lastRpReactAt = ctx.simNow;
    this.fire(entity, ctx, { kind: 'react', ev, parent });
  }

  private fire(entity: Entity, ctx: EngineCtx, trigger: RoundTrigger): void {
    if (this.inflight.has(entity.profile.userId) || entity.flags.agentBusy) return;
    this.inflight.add(entity.profile.userId);
    void this.runRound(entity, ctx, trigger)
      .catch((err) => logger.error(`RP 回合失败 @${entity.profile.handle}:`, err))
      .finally(() => this.inflight.delete(entity.profile.userId));
  }

  /** 跑一个完整回合（导出可等待，冒烟与控制口用）。 */
  async runRound(entity: Entity, ctx: EngineCtx, trigger: RoundTrigger): Promise<RoundOutcome | null> {
    const rp = this.llm.resolve('rp');
    const worldId = this.tuning.worldId;
    if (!rp || !worldId || !entity.auth?.token) return null;
    entity.flags.agentBusy = true;
    const uid = entity.profile.userId;
    const handle = entity.profile.handle;
    try {
      const parent = trigger.kind === 'react' ? trigger.parent : undefined;
      const live = await assembleLiveContext(
        {
          api: this.api,
          postById: (id) => ctx.view.postById(id),
          threadReplies: (rootId, limit) => ctx.view.threadReplies(rootId, limit),
        },
        entity, this.tuning, ctx.simNow, parent,
      );
      live.lifeLines = this.store.listLifeLines(uid);

      const target: PromptTarget | undefined = parent?.authorHandle
        ? { userId: parent.authorId, handle: parent.authorHandle, ...(parent.authorName ? { displayName: parent.authorName } : {}) }
        : undefined;
      const boundLine = trigger.kind === 'intent' && trigger.intent.lineId
        ? live.lifeLines.find((l) => l.id === trigger.intent.lineId)
        : undefined;
      const task = trigger.kind === 'intent'
        ? `到点了：你之前打算「${trigger.intent.note}」${boundLine ? `（关于「${boundLine.title}」）` : ''}。想发就写出来发；改主意也随你。`
        : `${target ? `@${target.handle} ` : ''}回复了你（来龙去脉见上）。要不要理、怎么理由你定。`;

      // CA 备料（同实时发帖路径：档案员翻窗口之外的增量）。
      let material = '';
      const ca = this.llm.resolve('ca');
      if (ca) {
        try {
          const r = await runContextAssembly(ca.provider, ca.model, this.scheduler, this.api, this.adminToken, this.tuning, this.store, {
            entity,
            personaText: readCharacterProfile(this.dataDir, worldId, handle),
            live,
            taskDetail: task,
          });
          material = r.material;
        } catch (err) {
          ctx.log(`CA 备料失败 @${handle}（回合继续无料跑）：${String(err)}`);
        }
      }

      const rng = ctx.runtime.rngFor(handle, ctx.tickNumber);
      const prompt = buildPersonaPrompt(this.dataDir, worldId, entity, task, this.tuning, target, {
        live,
        genre: parent ? '回复' : '帖子',
        rng,
      });

      // 回合工具循环
      const outcome: RoundOutcome = { likes: 0, intentsAdded: 0 };
      const executor: ToolExecutor = {
        definitions: roundToolDefs(),
        execute: async (name, input) => {
          try {
            switch (name) {
              case 'submit_post': {
                if (outcome.submitted !== undefined) return JSON.stringify({ error: '一回合至多发一条' });
                const content = String(input.content ?? '').trim();
                if (!content) return JSON.stringify({ error: '正文为空' });
                outcome.submitted = content;
                return JSON.stringify({ ok: true, note: '会在你这回合结束时发出' });
              }
              case 'decline': {
                outcome.declined = String(input.reason ?? '').trim() || '（未说明）';
                return JSON.stringify({ ok: true });
              }
              case 'add_intent': {
                const inHours = Number(input.inHours);
                const note = String(input.note ?? '').trim();
                if (!Number.isFinite(inHours) || !note) return JSON.stringify({ error: 'inHours/note 必填' });
                outcome.intentsAdded++;
                this.store.upsertIntent(uid, {
                  id: `${ctx.simNow}-r${outcome.intentsAdded}`,
                  dueAt: ctx.simNow + inHours * 3_600_000,
                  note,
                  ...(typeof input.lineId === 'string' && input.lineId ? { lineId: input.lineId } : {}),
                  status: 'pending',
                  createdAt: ctx.simNow,
                });
                return JSON.stringify({ ok: true });
              }
              case 'like_post': {
                const post = await ctx.view.postById(String(input.postId ?? ''));
                if (!post) return JSON.stringify({ error: '找不到该帖' });
                await doLike(entity, post, ctx);
                outcome.likes++;
                return JSON.stringify({ ok: true });
              }
              default:
                return JSON.stringify({ error: `Unknown tool: ${name}` });
            }
          } catch (err) {
            return JSON.stringify({ error: String(err) });
          }
        },
      };
      const runtime = new AgentRuntime(rp.provider, executor);
      const res = await runtime.run({
        systemPrompt: prompt.system,
        userMessage: `${material.trim() ? `【备料】\n${material.trim()}\n\n` : ''}${ROUND_MECHANICS}`,
        toolContext: { token: entity.auth.token, adminToken: this.adminToken, userId: uid, handle },
        model: rp.model,
        maxSteps: req<number>(this.tuning, 'life.rpRound.maxSteps'),
        maxTokens: req<number>(this.tuning, 'context.rp.maxOutputTokens'),
      });

      // 落地：写完即发（发布控制的完整形态属内容分层片）。
      if (outcome.submitted !== undefined) {
        const r = await commitPost(entity, {
          text: outcome.submitted,
          shape: parent ? 'reply' : 'standalone',
          ...(parent ? { replyToId: parent.id, rootId: parent.rootId } : {}),
          source: 'llm',
        }, ctx);
        if (r) {
          outcome.postId = r.id;
          entity.flags.lastPostAt = ctx.simNow;
          spendEnergy(entity, energyCosts(this.tuning).compose);
          resetBoredom(entity, this.tuning);
          recordNpcEvent(entity, {
            kind: parent ? 'own_reply_sent' : 'own_post_published',
            simTime: ctx.simNow,
            description: parent
              ? `你回复了 @${target?.handle ?? '?'} 的帖「${parent.text}」：「${outcome.submitted}」`
              : `你发了一条帖：「${outcome.submitted}」`,
          }, ctx.statusQueue, this.tuning);
          ctx.log(`📝 ${entity.profile.displayName}（RP 回合）发出：「${outcome.submitted}」`);
        }
      }
      if (trigger.kind === 'intent') {
        // 发成了标 done；她 decline 或发帖失败都标 skipped（社交网络不补发过去的计划）。
        this.store.setIntentStatus(uid, trigger.intent.id, outcome.postId ? 'done' : 'skipped');
      }
      if (outcome.declined !== undefined) ctx.log(`🙊 ${entity.profile.displayName} 这次不回应：${outcome.declined}`);

      this.trace.emitAgentLog({
        at: Date.now(),
        simTime: ctx.simNow,
        kind: 'rp_round',
        taskLabel: `RP:@${handle}`,
        summary: outcome.postId
          ? `[${trigger.kind}] 发出「${(outcome.submitted ?? '').slice(0, 80)}」`
          : `[${trigger.kind}] ${outcome.declined ? `不回应：${outcome.declined}` : '无产出'}${outcome.likes ? `；赞 ${outcome.likes}` : ''}`,
        detail: JSON.stringify({ trigger: trigger.kind, task, system: prompt.system, material, log: res.log, outcome }),
      });
      return outcome;
    } finally {
      entity.flags.agentBusy = false;
    }
  }
}
