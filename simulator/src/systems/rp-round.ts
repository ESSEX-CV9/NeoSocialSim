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
import { blk, renderXml, applyPromptOverrides, applyToolOverrides, type PromptBlock } from '../prompt/blocks.js';
import { resolveAgentOverride } from '../prompt/agent-prompt-config.js';
import { MediaSession, createMediaToolExecutor, mediaToolDefs, withEmbeds } from '../llm/media-tools.js';
import { MediaVision } from '../llm/vision.js';
import { assembleLiveContext } from '../prompt/live-context.js';
import { buildPersonaPrompt, readCharacterProfile, type PromptTarget } from '../prompt/persona-prompt.js';
import { runContextAssembly } from '../agents/ca.js';
import { commitPost } from './sm/commit.js';
import { dossierFor } from '../state/player-profile.js';
import { pickPostTopic } from './sm/topic-registry.js';
import { resolveTopPostTier, scheduleCascadeForPost } from './sm/cascade.js';
import { doLike, doRepost } from './sm/reply.js';
import { doFollow } from './sm/follow.js';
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
  | { kind: 'react'; ev: StatusEvent; parent: WorldPost }
  /** 闲逛回合（m5-player-presence.md §1.2）：没有任务，就是刷手机——看到什么理不理全归她，decline 是常态。 */
  | { kind: 'browse' };

interface RoundOutcome {
  submitted?: string;
  /** 发布形态（她自己选的：顶层/回复/引用）。 */
  submittedShape?: 'standalone' | 'reply' | 'quote';
  /** 回复/引用的对象帖 id。 */
  submittedTargetId?: string;
  /** 定时发布：顶层帖延迟这么多分钟发（她自己选的；未设=立刻发）。 */
  scheduleDelayMin?: number;
  /** 定时发布成功后的定时帖 id（有值=已排定、跳过即时发布）。 */
  scheduledId?: number;
  postId?: string;
  declined?: string;
  likes: number;
  reposts: number;
  follows: number;
  intentsAdded: number;
  /** 实际随帖发出的附件数（她自己选的；挂载失败降级后为 0）。 */
  mediaCount: number;
}

/**
 * 工具入参的帖子 id 归一化：LLM 常把上下文标注 `[post 25]` 整段抄进参数——
 * 剥掉括号/前缀词（post，兼容旧「帖」）/空白，只留 id 本体
 * （'[post 25]' / 'post25' / '帖 25' / ' 25 ' → '25'）。
 */
export function normalizePostRef(input: unknown): string {
  return String(input ?? '').replace(/[[\]【】\s]/g, '').replace(/^(post|帖)/i, '');
}

export const ROUND_MECHANICS = `This is one round of you being online. You may publish at most one thing
this round, through exactly one of:
- submit_post — a new top-level post on your feed;
- submit_reply — a reply under an existing post, seen only by people who
  open the thread;
- submit_quote — quote a post onto your own feed with your comment, seen
  by all your followers.
A tool call is you tapping 发布 on your phone — text outside tool calls
is never seen by anyone. Every post in the context is labeled [post N];
that N is the id you use to reply, quote or like.
You may also, any number of times: like_post to like something,
repost_post to reshare a post onto your feed as-is (when you have your
own words to add, use submit_quote instead),
follow_user to follow an account you want more of in your feed,
add_intent to note something you want to post later, and decline to end
the round without posting — a real person scrolls past most things, so
declining with a one-line reason is a perfectly normal outcome.
Images: search_media finds new material, read_line_media lists photos
already tied to your life (the same event keeps the same set of photos),
attach_media picks candidates by number — attach BEFORE you submit. If
nothing fits, post text-only; with no attach_media call the post has no
image, so never write anything that points at an image ("如图", "👆").
When you have posted or declined, stop.`;

export function roundToolDefs(): ToolDefinition[] {
  return [
    {
      name: 'submit_post',
      description:
        'Publish a new top-level post to your feed — it appears on your profile and your followers\' timelines. One submit_* call per round. To time it for later, set delayMinutes and it goes out then instead of now.',
      input_schema: {
        type: 'object',
        properties: {
          content: { type: 'string', description: 'post text (≤280 chars)' },
          delayMinutes: { type: 'number', description: 'optional: publish this many minutes from now instead of immediately (omit or 0 = post now)' },
        },
        required: ['content'],
      },
    },
    {
      name: 'submit_reply',
      description:
        'Reply under an existing post — seen only by people who open the thread. Works on any post: someone\'s reply (nested), or your own post (a follow-up). replyToId is the N from the [post N] label. One submit_* call per round.',
      input_schema: {
        type: 'object',
        properties: {
          content: { type: 'string', description: 'reply text (≤280 chars)' },
          replyToId: { type: 'string', description: 'id of the post being replied to (the N from [post N])' },
        },
        required: ['content', 'replyToId'],
      },
    },
    {
      name: 'submit_quote',
      description:
        'Quote a post onto your own feed with your comment — all your followers see it. The public way to respond or spotlight a fan. quoteOfId is the N from [post N]. One submit_* call per round.',
      input_schema: {
        type: 'object',
        properties: {
          content: { type: 'string', description: 'your comment (≤280 chars)' },
          quoteOfId: { type: 'string', description: 'id of the quoted post (the N from [post N])' },
        },
        required: ['content', 'quoteOfId'],
      },
    },
    {
      name: 'decline',
      description:
        'End this round without posting. A real person scrolls past most things — declining is a normal outcome, not a failure. Use it when nothing genuinely moves you to speak, when engaging would be out of character, or when you could not get material the post would need.',
      input_schema: { type: 'object', properties: { reason: { type: 'string', description: 'one line, in character' } } },
    },
    {
      name: 'add_intent',
      description:
        'Add an entry to your own posting plan (e.g. "follow up on this tonight").',
      input_schema: {
        type: 'object',
        properties: {
          inHours: { type: 'number', description: 'roughly how many hours from now' },
          note: { type: 'string', description: 'what it is about' },
          lineId: { type: 'string', description: 'which life thread it belongs to (optional)' },
          dmTo: { type: 'string', description: 'optional: an @handle — plan a private message to this person instead of a post' },
        },
        required: ['inHours', 'note'],
      },
    },
    {
      name: 'like_post',
      description: 'Like a post. postId is the N from the [post N] label.',
      input_schema: { type: 'object', properties: { postId: { type: 'string' } }, required: ['postId'] },
    },
    {
      name: 'repost_post',
      description:
        'Reshare a post onto your feed exactly as it is — all your followers see it, credited to its author. Use it when the post speaks for itself; when you want to add your own words, use submit_quote instead. postId is the N from [post N].',
      input_schema: { type: 'object', properties: { postId: { type: 'string' } }, required: ['postId'] },
    },
    {
      name: 'follow_user',
      description:
        "Follow an account so their posts show up in your feed — the lightweight way to say 'I want more of this person'. handle: the name after @ (shown next to every author). Follow sparingly, the way a real person would.",
      input_schema: { type: 'object', properties: { handle: { type: 'string', description: 'the name after @' } }, required: ['handle'] },
    },
  ];
}

export class RpRoundRunner {
  private inflight = new Set<string>();
  /** 视觉服务（caption/alt 沉淀）；环节不可用时内部自然降级。 */
  private readonly vision: MediaVision;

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
    this.vision = new MediaVision(llm, api, tuning);
  }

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

  /** 上次闲逛回合的真实时刻（每号，瞬态——真实间隔闸；重启重排无害）。 */
  private lastBrowseRealMs = new Map<string, number>();

  /**
   * 闲逛回合闹钟（m5-player-presence.md §1.2）：她在 Browsing 态（在线且在刷）时按节律唤起一个
   * 没有任务的回合——刷手机，理不理归她。两道闸与 GM/内容节奏同一原则：
   * 模拟日配额给世界手感（browsePerSimDay 期望值、随机间隔展开），真实间隔给烧钱上界
   * （browseMinRealIntervalMinutes——时钟 20 倍 ≠ 回合 20 倍）。
   * 闹钟落 flags.nextBrowseAtSim（瞬态）：首见先排不跑（开世界不齐射）；无 LLM 时照常推进闹钟（静默跳过）。
   */
  maybeRunBrowse(entity: Entity, ctx: EngineCtx, rng: () => number): void {
    const perDay = req<number>(this.tuning, 'life.rpRound.browsePerSimDay');
    if (perDay <= 0) return;
    const gapMs = (24 * 3_600_000 / perDay) * (0.5 + rng()); // 期望间隔 × [0.5, 1.5) 抖动
    if (entity.flags.nextBrowseAtSim <= 0) {
      entity.flags.nextBrowseAtSim = ctx.simNow + gapMs;
      return;
    }
    if (ctx.simNow < entity.flags.nextBrowseAtSim) return;
    if (this.inflight.has(entity.profile.userId) || entity.flags.agentBusy) return;

    // 真实间隔闸：不够间隔不跑也不推闹钟（闸一过即补跑，与 GM 被拦不丢事件同姿势）。
    const now = Date.now();
    const minRealMs = req<number>(this.tuning, 'life.rpRound.browseMinRealIntervalMinutes') * 60_000;
    if (now - (this.lastBrowseRealMs.get(entity.profile.userId) ?? 0) < minRealMs) return;

    entity.flags.nextBrowseAtSim = ctx.simNow + gapMs;
    this.lastBrowseRealMs.set(entity.profile.userId, now);
    this.fire(entity, ctx, { kind: 'browse' });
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
        ? `Your own plan is due: you meant to post about 「${trigger.intent.note}」${boundLine ? ` (tied to 「${boundLine.title}」)` : ''}. Write and post it if you still want to — changing your mind is fine too.`
        : trigger.kind === 'browse'
          ? 'You have a spare moment and you are scrolling your feed (the feed section above is what your phone shows right now). No task, no obligation — if something genuinely catches you, react to it or say something of your own; a real person scrolls past almost everything, so declining is the most common way this ends.'
          : `${target ? `${target.displayName ? `${target.displayName} (@${target.handle})` : `@${target.handle}`} ` : 'Someone '}replied to you (thread above). Whether and how to respond is yours to decide.`;

      // CA 备料（同实时发帖路径：档案员翻窗口之外的增量）。对方有玩家档案则随简报入 CA（隔离关卡在 CA）。
      let material = '';
      const ca = this.llm.resolve('ca');
      if (ca) {
        const dossier = target ? dossierFor(this.dataDir, worldId, target.handle, target.displayName) : undefined;
        try {
          const r = await runContextAssembly(ca.provider, ca.model, this.scheduler, this.api, this.adminToken, this.tuning, this.store, {
            entity,
            personaText: readCharacterProfile(this.dataDir, worldId, handle),
            live,
            taskDetail: task,
            ...(dossier ? { counterpartDossier: dossier } : {}),
            ...(target ? { counterpartFamiliarity: entity.relationships.get(target.userId)?.salience ?? 0 } : {}),
          }, { trace: this.trace, simNow: ctx.simNow });
          material = r.material;
        } catch (err) {
          ctx.log(`CA 备料失败 @${handle}（回合继续无料跑）：${String(err)}`);
        }
      }

      const prompt = buildPersonaPrompt(this.dataDir, worldId, entity, task, this.tuning, target, {
        live,
        genre: parent ? '回复' : '帖子',
      });

      // 回合工具循环。形态归她：三个发帖工具三种形态，引擎不再按触发类型代订（挂串/引用的对象由工具参数指认）。
      // 媒体工具恒注入（设计 §6.2：纯 LLM 配不配图归她）——编号候选与已选附件在会话侧持有。
      const mediaSession = new MediaSession();
      const mediaExec = createMediaToolExecutor(this.api, this.tuning, mediaSession, {
        store: this.store,
        uid,
        vision: this.vision,
        includeVideo: true, // 纯 LLM 恒有视频工具（用不用归她）

        // 直接看图（§6.4 第 4 层）：作者开关 + 本回合写手模型带能看图标记
        directVision: this.llm.media().directVision && rp.vision === true,
      });
      // 作者覆盖 'rp_round'（回合玩法块 + 回合/媒体工具说明）；系统提示词侧共用 'rp'（buildPersonaPrompt 内解析）。
      const ovRound = resolveAgentOverride(this.dataDir, worldId, 'rp_round');
      const outcome: RoundOutcome = { likes: 0, reposts: 0, follows: 0, intentsAdded: 0, mediaCount: 0 };
      let replyRootId: string | undefined; // submit_reply 校验时顺手取父帖串根，供 commit 落 meta
      const executor: ToolExecutor = {
        definitions: applyToolOverrides([...roundToolDefs(), ...mediaToolDefs(true)], ovRound),
        execute: async (name, input, toolCtx) => {
          try {
            switch (name) {
              case 'submit_post':
              case 'submit_reply':
              case 'submit_quote': {
                if (outcome.submitted !== undefined) return JSON.stringify({ error: '一回合至多发一条' });
                const content = String(input.content ?? '').trim();
                if (!content) return JSON.stringify({ error: '正文为空' });
                if (name === 'submit_post') {
                  outcome.submittedShape = 'standalone';
                  const dm = Number(input.delayMinutes);
                  if (Number.isFinite(dm) && dm > 0) outcome.scheduleDelayMin = dm;
                } else {
                  const rawId = normalizePostRef(name === 'submit_reply' ? input.replyToId : input.quoteOfId);
                  const targetPost = rawId ? await ctx.view.postById(rawId) : undefined;
                  if (!targetPost) return JSON.stringify({ error: `找不到帖「${rawId}」——上下文里 [post N] 的 N 就是 id，只填 N 本身` });
                  outcome.submittedShape = name === 'submit_reply' ? 'reply' : 'quote';
                  outcome.submittedTargetId = targetPost.id;
                  if (name === 'submit_reply') replyRootId = targetPost.rootId;
                }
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
                  ...(typeof input.dmTo === 'string' && input.dmTo.trim() ? { dmTo: input.dmTo.trim().replace(/^@/, '') } : {}),
                  status: 'pending',
                  createdAt: ctx.simNow,
                });
                return JSON.stringify({ ok: true });
              }
              case 'like_post': {
                const post = await ctx.view.postById(normalizePostRef(input.postId));
                if (!post) return JSON.stringify({ error: '找不到该帖——上下文里 [post N] 的 N 就是 id，只填 N 本身' });
                await doLike(entity, post, ctx);
                outcome.likes++;
                return JSON.stringify({ ok: true });
              }
              case 'repost_post': {
                const post = await ctx.view.postById(normalizePostRef(input.postId));
                if (!post) return JSON.stringify({ error: '找不到该帖——上下文里 [post N] 的 N 就是 id，只填 N 本身' });
                if (post.authorId === entity.profile.userId) return JSON.stringify({ error: '不能转发自己的帖（想补充用 submit_post 接着说）' });
                const done = await doRepost(entity, post, ctx);
                if (done) outcome.reposts++;
                return JSON.stringify(done ? { ok: true } : { ok: true, note: '这条你已经转发过了' });
              }
              case 'follow_user': {
                const handle = String(input.handle ?? '').replace(/^@/, '').trim();
                if (!handle) return JSON.stringify({ error: 'handle 必填（@后面的名字）' });
                if (handle.toLowerCase() === entity.profile.handle.toLowerCase()) return JSON.stringify({ error: '不能关注自己' });
                // 解析目标 id：被驱动账号直接查，站外账号走公开 API（flags.following 按 id 记账防重）。
                let target = [...ctx.entityMap.values()].find((e) => e.profile.handle.toLowerCase() === handle.toLowerCase());
                let id = target?.profile.userId;
                let displayName = target?.profile.displayName;
                if (!id) {
                  try {
                    const res = (await ctx.api.getUserByHandle(handle, entity.auth?.token)) as { user?: { id: number | string; displayName?: string } };
                    if (res.user?.id !== undefined) { id = String(res.user.id); displayName = res.user.displayName; }
                  } catch { /* 查无此人 */ }
                }
                if (!id) return JSON.stringify({ error: `找不到 @${handle} 这个账号` });
                if (entity.flags.following.has(id)) return JSON.stringify({ ok: true, note: '你已经关注过这个账号了' });
                const ok = await doFollow(entity, { id, handle, ...(displayName ? { displayName } : {}) }, ctx, 'RP 回合');
                if (ok) outcome.follows++;
                return JSON.stringify(ok ? { ok: true } : { error: '这次没关注成（今天关注的人有点多了）' });
              }
              case 'search_media':
              case 'search_video':
              case 'read_line_media':
              case 'attach_media':
                return mediaExec.execute(name, input, toolCtx);
              default:
                return JSON.stringify({ error: `Unknown tool: ${name}` });
            }
          } catch (err) {
            return JSON.stringify({ error: String(err) });
          }
        },
      };
      const roundBlocks: PromptBlock[] = [];
      if (material.trim()) roundBlocks.push(blk('context_material', '备料', 'dynamic', material.trim(), 'context_material'));
      roundBlocks.push(blk('mechanics', '回合玩法', 'static', ROUND_MECHANICS, 'mechanics'));
      const runtime = new AgentRuntime(rp.provider, executor);
      const res = await runtime.run({
        systemPrompt: prompt.system,
        userMessage: renderXml(applyPromptOverrides('user', roundBlocks, ovRound)),
        toolContext: { token: entity.auth.token, adminToken: this.adminToken, userId: uid, handle },
        model: rp.model,
        maxSteps: req<number>(this.tuning, 'life.rpRound.maxSteps'),
        maxTokens: req<number>(this.tuning, 'context.rp.maxOutputTokens'),
      });

      // 定时发布分支（她给 submit_post 设了 delayMinutes）：走网站定时帖 API（与真人同一路径），
      // 到点由服务端普通发出——不经引擎 commitPost 的话题/判档/级联（定时是罕见动作，可接受的简化）。
      // 排定失败则 scheduledId 留空、下面即时发布分支兜底当场发出。
      if (outcome.submitted !== undefined && outcome.scheduleDelayMin && (outcome.submittedShape ?? 'standalone') === 'standalone') {
        const mediaIds = mediaSession.attachedIds();
        try {
          const sres = await this.api.createScheduledPost(entity.auth.token, {
            content: withEmbeds(outcome.submitted, mediaSession),
            scheduledAt: ctx.simNow + outcome.scheduleDelayMin * 60_000,
            ...(mediaIds.length ? { mediaIds } : {}),
          });
          outcome.scheduledId = sres.id;
          entity.flags.lastPostAt = ctx.simNow;
          spendEnergy(entity, energyCosts(this.tuning).compose);
          resetBoredom(entity, this.tuning);
          ctx.log(`⏰ ${entity.profile.displayName} 排定定时帖（${outcome.scheduleDelayMin} 分钟后发）：「${outcome.submitted}」`);
        } catch (err) {
          ctx.log(`定时帖排定失败 @${handle}（改为当场发出兜底）：${String(err)}`);
        }
      }
      // 落地：写完即发（发布控制的完整形态属内容分层片）。形态与对象取自她的工具选择。
      if (outcome.submitted !== undefined && outcome.scheduledId === undefined) {
        const shape = outcome.submittedShape ?? 'standalone';
        const targetId = outcome.submittedTargetId;
        const mediaIds = mediaSession.attachedIds();
        // 话题标记（L5-3 遗留）：给纯 LLM 自主发的顶层帖就近判定话题，好让库存回复挂靠。
        let postTopic: { scene: string; topic: { scene: string; bindings: Record<string, string> } } | undefined;
        if (shape === 'standalone' && ctx.topics) {
          const scene = pickPostTopic(ctx.topics, entity.profile.factions, entity.profile.interests, ctx.rivals, outcome.submitted);
          if (scene) postTopic = { scene, topic: { scene, bindings: {} } };
        }
        // 注意力判档（仅顶层帖）：主角是核心号 → 恒高档 → 级联给她配足回复。
        const tier =
          shape === 'standalone'
            ? resolveTopPostTier({
                drivingMode: entity.profile.drivingMode,
                ...(postTopic ? { topicName: postTopic.scene, scene: postTopic.scene } : {}),
                ...(ctx.topics ? { topics: ctx.topics } : {}),
                runtime: ctx.runtime,
                tuning: this.tuning,
              })
            : undefined;
        const r = await commitPost(entity, {
          // 嵌入视频：她选定的链接卡附在正文末尾（网站渲染成播放卡片）
          text: withEmbeds(outcome.submitted, mediaSession),
          shape,
          ...(shape === 'reply' && targetId ? { replyToId: targetId, rootId: replyRootId ?? targetId } : {}),
          ...(shape === 'quote' && targetId ? { quoteOfId: targetId } : {}),
          ...(postTopic ? { scene: postTopic.scene, topic: postTopic.topic } : {}),
          ...(tier ? { attentionTier: tier } : {}),
          source: 'llm',
          ...(mediaIds.length ? { mediaIds } : {}),
        }, ctx);
        if (r) {
          outcome.postId = r.id;
          outcome.mediaCount = r.mediaAttached ? mediaIds.length : 0;
          entity.flags.lastPostAt = ctx.simNow;
          spendEnergy(entity, energyCosts(this.tuning).compose);
          resetBoredom(entity, this.tuning);
          const targetPost = targetId ? await ctx.view.postById(targetId) : undefined;
          const targetWho = `@${targetPost?.authorHandle ?? '?'}`;
          const mediaNote = outcome.mediaCount ? `（配图 ${outcome.mediaCount} 张）` : '';
          recordNpcEvent(entity, {
            kind: shape === 'reply' ? 'own_reply_sent' : 'own_post_published',
            simTime: ctx.simNow,
            description:
              shape === 'reply'
                ? `你回复了 ${targetWho} 的帖「${targetPost?.text ?? ''}」：「${outcome.submitted}」${mediaNote}`
                : shape === 'quote'
                  ? `你引用了 ${targetWho} 的帖「${targetPost?.text ?? ''}」并说：「${outcome.submitted}」${mediaNote}`
                  : `你发了一条帖：「${outcome.submitted}」${mediaNote}`,
            postId: r.id,
          }, ctx.statusQueue, this.tuning);
          ctx.log(`📝 ${entity.profile.displayName}（RP 回合·${shape}）发出：「${outcome.submitted}」${mediaNote}`);
          // 主角顶层帖（有话题标记的）按档位排级联回复，好让状态机号/氛围号来接茬。
          if (tier && postTopic) {
            scheduleCascadeForPost({
              store: this.store,
              tuning: this.tuning,
              rng: ctx.runtime.rngFor(`cascade:${r.id}`, ctx.tickNumber),
              simNow: ctx.simNow,
              tier,
              rootPostId: r.id,
              topic: postTopic.scene,
              ...(entity.profile.language ? { language: entity.profile.language } : ctx.worldLanguage ? { language: ctx.worldLanguage } : {}),
            });
          }
        }
      }
      if (trigger.kind === 'intent') {
        // 发成了（当场发或排定定时帖）标 done；她 decline 或发帖失败都标 skipped（社交网络不补发过去的计划）。
        this.store.setIntentStatus(uid, trigger.intent.id, outcome.postId || outcome.scheduledId ? 'done' : 'skipped');
      }
      if (outcome.declined !== undefined) ctx.log(`🙊 ${entity.profile.displayName} 这次不回应：${outcome.declined}`);

      this.trace.emitAgentLog({
        at: Date.now(),
        simTime: ctx.simNow,
        kind: 'rp_round',
        taskLabel: `RP:@${handle}`,
        summary: outcome.postId
          ? `[${trigger.kind}] 发出「${(outcome.submitted ?? '').slice(0, 80)}」${outcome.mediaCount ? `（配图 ${outcome.mediaCount}）` : ''}`
          : `[${trigger.kind}] ${outcome.declined ? `不回应：${outcome.declined}` : '无产出'}${outcome.likes ? `；赞 ${outcome.likes}` : ''}`,
        detail: JSON.stringify({ trigger: trigger.kind, task, system: prompt.system, material, log: res.log, outcome }),
      });
      return outcome;
    } finally {
      entity.flags.agentBusy = false;
    }
  }
}
