import type { InventoryStance, LoadedPools } from '@socialsim/shared';
import type { Entity, System, TickContext } from '../ecs/types.js';
import type { ApiClient } from '../api-client.js';
import type { TuningService } from '../tuning/tuning-service.js';
import type { TraceSink } from '../trace/trace-sink.js';
import type { NpcStateStore, CascadeReaction } from '../state/npc-state-store.js';
import type { WorldRuntime } from './sm/world-runtime.js';
import type { FactionRivals } from './sm/faction-rivals.js';
import { TopicRegistry, allowedStancesFor, topicRelationOf } from './sm/topic-registry.js';
import { commitPost, type CommitCtx, type CommitSpec, type Poster } from './sm/commit.js';
import { modeForIntent } from './sm/content.js';
import { renderAndCommitReply } from './sm/reply.js';
import { usesLlmContent } from './sm/activity.js';
import { WorldView, type WorldPost } from './sm/world-view.js';
import type { EngineCtx } from './sm/engine-ctx.js';
import type { ContentSource } from '../content-source/types.js';
import type { StatusWritebackQueue } from './status-writeback-queue.js';
import type { RpRoundRunner } from './rp-round.js';
import type { AmbientRoster } from '../ambient/ambient-roster.js';
import { req } from './sm/util.js';
import { logger } from '../logger.js';

/**
 * 推送级联调度器（L5-4，设计 m5-content-production.md §5.4）：一条顶层帖发出时按档位排了若干条延迟反应
 * （见 sm/cascade.ts scheduleCascadeForPost），本系统每 tick 把到点的反应点火——现挑一个话题/立场相容的账号
 * 领一条回复发出去，回复陆续到达（"我发了帖，过一会儿真有人接茬"）。
 *
 * 挑人（同打包发布器 L5-3b 的先状态机号、不够才氛围号补位）：
 *  - **主路：驱动的状态机号**（pure_sim / half_llm，本串没发过言、语言对、话题立场相容）——走完整回复路径
 *    renderAndCommitReply（它自己决立场、更新情绪/关系、被回复者收到后果）。half_llm 触发实时生成故脱钩不阻塞 tick。
 *  - **补位：纯氛围号**（世界账号太少时），领一条同话题库存回复发出（无 Entity、不做情绪记账；模板兜底不适用它）。
 * 低档 / 深层楼中楼强制只用模板（poolOnly），且低档无驱动号可用即冷着（不硬拉氛围号，"0 就是 0"）。
 * 发出后按概率、逐层衰减地再往下追一条楼中楼（深度受 cascade.maxDepth 限）。重启安全：pending 行留在库、续跑。
 */
export class CascadeScheduler implements System {
  readonly name = 'CascadeScheduler';
  private view: WorldView;

  constructor(
    private api: ApiClient,
    private tuning: TuningService,
    private trace: TraceSink,
    private store: NpcStateStore,
    private getPools: () => LoadedPools,
    private contentSource: ContentSource,
    private runtime: WorldRuntime,
    private entityMap: Map<string, Entity>,
    private rivals: FactionRivals,
    private topics: TopicRegistry,
    private ambient: AmbientRoster,
    private worldLanguage: string,
    private statusQueue: StatusWritebackQueue | null = null,
    private rpRounds: RpRoundRunner | null = null,
    private dataDir: string = '',
  ) {
    this.view = new WorldView(api, store);
  }

  async update(_entities: Entity[], tick: TickContext): Promise<void> {
    const simNow = tick.simTime;
    const rng = this.runtime.rngFor('cascade', tick.tickNumber);
    const ctx = this.makeCtx(simNow, tick.tickNumber);
    const due = this.store.listDueCascadeReactions(simNow, req<number>(this.tuning, 'cascade.maxDrainPerTick'));
    for (const r of due) {
      try {
        await this.fireReaction(r, ctx, rng);
      } catch (err) {
        logger.error(`cascade reaction #${r.id} fire error:`, err);
        this.store.advanceCascadeReaction(r.id, 'aborted');
      }
    }
    this.ambient.persist();
  }

  /** 每 tick 拼一个运行上下文（renderAndCommitReply / commitPost / receiveReply 要用）。 */
  private makeCtx(simNow: number, tickNumber: number): EngineCtx {
    return {
      api: this.api,
      tuning: this.tuning,
      dataDir: this.dataDir,
      trace: this.trace,
      store: this.store,
      pools: this.getPools,
      contentSource: this.contentSource,
      view: this.view,
      runtime: this.runtime,
      entityMap: this.entityMap,
      rivals: this.rivals,
      topics: this.topics,
      worldLanguage: this.worldLanguage,
      statusQueue: this.statusQueue,
      rpRounds: this.rpRounds,
      simNow,
      tickNumber,
      log: (m: string) => logger.info(m),
    };
  }

  private async fireReaction(r: CascadeReaction, ctx: EngineCtx, rng: () => number): Promise<void> {
    const parent = await this.view.postById(r.parentPostId);
    if (!parent) {
      this.store.advanceCascadeReaction(r.id, 'aborted'); // 父帖没了（被删/查不到）→ 无处可挂
      return;
    }
    const threadUsed = await this.threadUsedAuthors(r.rootPostId);

    // ① 主路：驱动的状态机号。
    const reactor = this.pickDrivenReactor(r.topic, threadUsed, r.language ?? this.worldLanguage, rng);
    if (reactor) {
      const opts = r.poolOnly ? { poolOnly: true } : undefined;
      if (usesLlmContent(reactor)) {
        // 半 LLM：实时 CA→RP 生成（几十秒级），脱钩执行不阻塞 drain；agentBusy 已在挑人时排除。
        void renderAndCommitReply(reactor, parent, ctx, rng, opts).catch((err) =>
          logger.error(`cascade half-LLM reply failed @${reactor.profile.handle}:`, err),
        );
        this.store.advanceCascadeReaction(r.id, 'done');
        return;
      }
      const res = await renderAndCommitReply(reactor, parent, ctx, rng, opts);
      if (res) {
        this.store.advanceCascadeReaction(r.id, 'done');
        this.maybeBranch(r, res.id, ctx.simNow, rng);
        return;
      }
      // 状态机号产不出内容（无货且无模板）→ 落氛围号补位。
    }

    // ② 补位：纯氛围号（低档 poolOnly 不补——冷着，"0 就是 0"）。
    if (!r.poolOnly) {
      const done = await this.fireAmbient(r, parent, threadUsed, ctx.simNow, rng);
      if (done) {
        this.store.advanceCascadeReaction(r.id, 'done');
        return;
      }
    }
    this.store.advanceCascadeReaction(r.id, 'aborted'); // 凑不出账号/无货 → 这条反应作罢（不重排）
  }

  /** 本串已发过言的作者（根作者 + 各楼回复作者）：同号一串至多一次。 */
  private async threadUsedAuthors(rootPostId: string): Promise<Set<string>> {
    const used = new Set<string>();
    const root = await this.view.postById(rootPostId);
    if (root) used.add(root.authorId);
    const scanLimit = req<number>(this.tuning, 'reaction.browseScanLimit');
    const replies = await this.view.threadReplies(rootPostId, scanLimit);
    for (const p of replies) used.add(p.authorId);
    return used;
  }

  /**
   * 挑一个驱动的状态机号当反应者：pure_sim / half_llm、有 token、本串没用过、语言对、话题立场相容
   * （allowedStancesFor 非空即相容——立场由它自己 decideReplyIntent 决，不在此指定）。half_llm 占线的排除。
   */
  private pickDrivenReactor(topicName: string | undefined, threadUsed: Set<string>, wantLang: string, rng: () => number): Entity | null {
    const topic = topicName ? this.topics.get(topicName) : undefined;
    if (!topic) return null; // 无注册话题 → 无从判相容/领同话题库存
    const cands = [...this.entityMap.values()].filter((e) => {
      const dm = e.profile.drivingMode;
      if (dm !== 'pure_sim' && dm !== 'half_llm') return false;
      if (!e.auth?.token) return false;
      if (threadUsed.has(e.profile.userId)) return false;
      if (usesLlmContent(e) && e.flags.agentBusy) return false; // 半 LLM 占线不派活
      if ((e.profile.language ?? wantLang) !== wantLang) return false;
      const rel = topicRelationOf(topic, e.profile.factions, e.profile.interests, this.rivals);
      return allowedStancesFor(rel).length > 0;
    });
    return cands.length ? cands[Math.floor(rng() * cands.length)] ?? null : null;
  }

  /** 氛围号补位：领一个同语言氛围号 + 一条同话题库存回复，直接 commit（无 Entity、不做情绪记账）。成功返回 true。 */
  private async fireAmbient(r: CascadeReaction, parent: WorldPost, threadUsed: Set<string>, simNow: number, rng: () => number): Promise<boolean> {
    const topic = r.topic ? this.topics.get(r.topic) : undefined;
    if (!topic) return false;
    const stance = this.pickAmbientStance(rng);
    const poster: Poster | null = await this.ambient.lease(topic, stance, threadUsed, simNow, rng, r.language);
    if (!poster) return false;
    const text = this.leaseAmbientReplyText(r.topic!, stance, r.language ?? this.worldLanguage, simNow, rng);
    if (!text) return false; // 氛围号无货可领（模板兜底不适用它）→ 跳过

    const sentiment = stanceToSentiment(stance);
    const spec: CommitSpec = {
      text,
      shape: 'reply',
      replyToId: parent.id,
      rootId: parent.rootId,
      scene: r.topic!,
      topic: { scene: r.topic!, bindings: {} },
      source: 'inventory',
      sentiment,
      ...(stance !== 'neutral' ? { mode: modeForIntent(stance as never, this.tuning), intent: stance as never } : {}),
    };
    const cctx: CommitCtx = {
      api: this.api,
      tuning: this.tuning,
      store: this.store,
      trace: this.trace,
      runtime: this.runtime,
      simNow,
      log: (m) => logger.info(m),
    };
    const res = await commitPost(poster, spec, cctx);
    if (!res) return false;
    logger.info(`💬 级联氛围补位 @${poster.profile.handle} 回「${r.topic}」：「${text}」`);
    return true;
  }

  /** 领一条氛围号用的库存回复（同 inventory-content-source.renderReply 的领取，但无 Entity）。 */
  private leaseAmbientReplyText(topicName: string, stance: InventoryStance, lang: string, simNow: number, rng: () => number): string | null {
    const reuseMs = req<number>(this.tuning, 'inventory.reuseIntervalSimMin') * 60_000;
    const maxUses = req<number>(this.tuning, 'inventory.maxUses');
    const stances: InventoryStance[] = stance === 'earnest' ? ['earnest', 'neutral'] : [stance];
    const leasable = this.store.listLeasableInventory(topicName, 'reply', stances, simNow, reuseMs, lang);
    const exact = leasable.filter((i) => i.stance === stance);
    const item = pick(exact, rng) ?? pick(leasable, rng);
    if (!item) return null;
    this.store.markInventoryUse(item.id, simNow, maxUses);
    return item.text;
  }

  /** 氛围号是白纸路人，立场按库存 stanceMix 权重抽（防翻脸/冷却由名册 lease 兜）。 */
  private pickAmbientStance(rng: () => number): InventoryStance {
    const mix = req<Record<string, number>>(this.tuning, 'inventory.stanceMix');
    const entries = Object.entries(mix) as Array<[InventoryStance, number]>;
    const total = entries.reduce((s, [, w]) => s + w, 0);
    let x = rng() * total;
    for (const [s, w] of entries) {
      x -= w;
      if (x <= 0) return s;
    }
    return 'neutral';
  }

  /** 一条反应发出后，按概率、逐层衰减地再往下追一条楼中楼（深度受限、够深起只用模板）。 */
  private maybeBranch(r: CascadeReaction, newReplyId: string, simNow: number, rng: () => number): void {
    const maxDepth = req<number>(this.tuning, 'cascade.maxDepth');
    if (r.depth >= maxDepth) return;
    const branchProb = req<number>(this.tuning, 'cascade.branchProb');
    const branchDecay = req<number>(this.tuning, 'cascade.branchDecay');
    if (rng() >= branchProb * Math.pow(branchDecay, r.depth)) return;
    const childDepth = r.depth + 1;
    const deepPoolOnly = childDepth >= req<number>(this.tuning, 'cascade.deepPoolOnlyDepth');
    const gap = req<{ min: number; max: number }>(this.tuning, 'cascade.delaySimMin');
    const at = simNow + (gap.min + rng() * Math.max(0, gap.max - gap.min)) * 60_000;
    this.store.enqueueCascadeReactions([
      {
        rootPostId: r.rootPostId,
        parentPostId: newReplyId,
        ...(r.topic ? { topic: r.topic } : {}),
        tier: r.tier,
        depth: childDepth,
        poolOnly: r.poolOnly || deepPoolOnly,
        nextAtSim: Math.round(at),
        ...(r.language ? { language: r.language } : {}),
      },
    ]);
  }
}

function pick<T>(arr: T[], rng: () => number): T | null {
  if (!arr.length) return null;
  return arr[Math.floor(rng() * arr.length)] ?? null;
}

function stanceToSentiment(stance: InventoryStance): 'friendly' | 'hostile' | 'neutral' {
  if (stance === 'attack' || stance === 'mock') return 'hostile';
  if (stance === 'support') return 'friendly';
  return 'neutral';
}
