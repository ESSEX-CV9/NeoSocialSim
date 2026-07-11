import type { LoadedPools } from '@socialsim/shared';
import type { Entity, System, TickContext } from '../ecs/types.js';
import type { ApiClient } from '../api-client.js';
import type { TuningService } from '../tuning/tuning-service.js';
import type { TraceSink } from '../trace/trace-sink.js';
import type { NpcStateStore, CascadeReaction } from '../state/npc-state-store.js';
import type { WorldRuntime } from './sm/world-runtime.js';
import type { FactionRivals } from './sm/faction-rivals.js';
import { TopicRegistry, pinFor, stancesForAccount } from './sm/topic-registry.js';
import { decideReplyIntent } from './sm/intent.js';
import { renderAndCommitReply, tryCascadeRepost } from './sm/reply.js';
import { usesLlmContent } from './sm/activity.js';
import { maybeBranchReaction } from './sm/cascade.js';
import { pickAmbientStance } from './sm/cast.js';
import { WorldView } from './sm/world-view.js';
import type { EngineCtx } from './sm/engine-ctx.js';
import type { ContentSource } from '../content-source/types.js';
import type { StatusWritebackQueue } from './status-writeback-queue.js';
import type { RpRoundRunner } from './rp-round.js';
import type { ReplyBatchRunner } from './reply-batch-runner.js';
import type { AmbientRoster } from '../ambient/ambient-roster.js';
import { req } from './sm/util.js';
import { logger } from '../logger.js';

/**
 * 推送级联调度器（v2 §5.4 点火现写）：一条顶层帖发出时按档位排了若干条延迟反应
 * （见 sm/cascade.ts scheduleCascadeForPost），本系统每 tick 把到点的反应点火。
 *
 * 点火不再领罐头（回复退出预生成）——为每条反应配好说话人与立场后**攒进当 tick 现写批**
 * （ReplyBatchRunner），tick 末一次批量调用看着父帖集体写出（每 tick ≤1 调用，§4.1）：
 *  - **主路：驱动的状态机号**（pure_sim / half_llm，本串没发过言、语言对、话题立场相容）。
 *    half_llm 走实时 CA→RP 完整管线（全价，驱动账号的表演）；pure_sim 进现写批。
 *  - **补位：册内氛围号**（够格的驱动号不够时）——lease 挑人（冷却/防翻脸/低曝光/现造）进现写批。
 *  - batch 环节无模型时：pure_sim 退老路（内容来源→模板兜底）；氛围位冷着（不硬凑）。
 * 低档 / 深层楼中楼强制只用模板（poolOnly），且低档无驱动号可用即冷着（"0 就是 0"）。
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
    private replyBatch: ReplyBatchRunner | null = null,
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
    // tick 末冲批：本 tick 攒的（级联 + watchThread 窄环）一次调用集体写出（§4.1 每 tick ≤1 调用）。
    this.replyBatch?.flush(ctx, rng);
    this.ambient.persist();
  }

  /** 每 tick 拼一个运行上下文（renderAndCommitReply / 现写批提交要用）。 */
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
      replyBatch: this.replyBatch,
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
    const branchRef = { rootPostId: r.rootPostId, ...(r.topic ? { topic: r.topic } : {}), tier: r.tier, depth: r.depth, poolOnly: r.poolOnly, ...(r.language ? { language: r.language } : {}) };

    // 光环通用反应（真人无话题帖，aura-watcher）：无话题、无立场。不混转发（无话题实质不该被转）。
    // mid/high 档先试派半 LLM 实时写（看着父帖写、无话题门槛——温和/主角光环配得上正经回复，
    // m5-player-presence.md §1.3）；凑不出或低档（poolOnly）落 pure_sim 模板；都凑不出就少几条（"0 就是 0"）。
    if (r.generic) {
      if (!r.poolOnly) {
        const half = this.pickGenericReactor(threadUsed, r.language ?? this.worldLanguage, rng, 'half_llm');
        if (half) {
          // 半 LLM 实时 CA→RP（几十秒级），脱钩执行不阻塞 drain；agentBusy 已在挑人时排除。
          void renderAndCommitReply(half, parent, ctx, rng).catch((err) =>
            logger.error(`generic half-LLM reply failed @${half.profile.handle}:`, err),
          );
          this.store.advanceCascadeReaction(r.id, 'done');
          return;
        }
      }
      const reactor = this.pickGenericReactor(threadUsed, r.language ?? this.worldLanguage, rng, 'pure_sim');
      if (reactor) {
        const res = await renderAndCommitReply(reactor, parent, ctx, rng, { poolOnly: true, forcedIntent: 'earnest' });
        if (res) {
          this.store.advanceCascadeReaction(r.id, 'done');
          return;
        }
      }
      this.store.advanceCascadeReaction(r.id, 'aborted');
      return;
    }

    // 转发混入（m5-behavior-parity §2）：热帖的延迟反应按比例出转发——零成本的"在传播"信号。
    // 只在顶层反应位（depth 0）出，楼中楼照旧回复；挑不出合适的转发人就落回回复路径，不浪费反应位。
    if (r.depth === 0 && rng() < req<number>(this.tuning, 'cascade.repostShare')) {
      const reposter = this.pickDrivenReactor(r.topic, threadUsed, r.language ?? this.worldLanguage, rng);
      if (reposter && (await tryCascadeRepost(reposter, parent, ctx))) {
        this.store.advanceCascadeReaction(r.id, 'done');
        return;
      }
    }

    // 低档/深层填充位：只用模板，不进现写批（零成本位就该零成本）。
    if (r.poolOnly) {
      const reactor = this.pickDrivenReactor(r.topic, threadUsed, r.language ?? this.worldLanguage, rng, /*simOnly*/ true);
      if (reactor) {
        const res = await renderAndCommitReply(reactor, parent, ctx, rng, { poolOnly: true });
        if (res) {
          this.store.advanceCascadeReaction(r.id, 'done');
          maybeBranchReaction(this.store, this.tuning, rng, r, res.id, ctx.simNow);
          return;
        }
      }
      this.store.advanceCascadeReaction(r.id, 'aborted'); // 低档冷着，"0 就是 0"
      return;
    }

    // ① 主路：驱动的状态机号。half_llm 实时（驱动账号的全价表演）；pure_sim 进现写批。
    const reactor = this.pickDrivenReactor(r.topic, threadUsed, r.language ?? this.worldLanguage, rng);
    if (reactor && usesLlmContent(reactor)) {
      // 半 LLM：实时 CA→RP 生成（几十秒级），脱钩执行不阻塞 drain；agentBusy 已在挑人时排除。
      void renderAndCommitReply(reactor, parent, ctx, rng).catch((err) =>
        logger.error(`cascade half-LLM reply failed @${reactor.profile.handle}:`, err),
      );
      this.store.advanceCascadeReaction(r.id, 'done');
      return;
    }
    if (this.replyBatch?.hasLlm()) {
      if (reactor) {
        let intent = decideReplyIntent(reactor, parent, rng, this.tuning, this.rivals);
        // 作者指定看法的账号：态度钳进该看法允许的集合（docs/m5-topic-dossier.md，指定对非实时路径是硬性的）。
        const topicInfo = r.topic ? this.topics.get(r.topic) : undefined;
        const pin = topicInfo ? pinFor(topicInfo, reactor.profile.handle) : null;
        if (pin && pin !== 'silent' && !pin.stances.includes(intent)) {
          const clamped = pin.stances.filter((s): s is typeof intent => s !== 'neutral');
          if (!clamped.length) {
            this.store.advanceCascadeReaction(r.id, 'aborted'); // 该看法只许中立而回复意图需表态：作罢
            return;
          }
          intent = clamped[Math.floor(rng() * clamped.length)]!;
        }
        const accepted = this.replyBatch.collectSim(reactor, parent, intent, ctx, branchRef);
        this.store.advanceCascadeReaction(r.id, accepted ? 'done' : 'aborted'); // 超单批上限：这条作废（宁缺毋滥）
        return;
      }
      // ② 补位：册内氛围号（lease 兜冷却/防翻脸/低曝光/现造）。
      const topic = r.topic ? this.topics.get(r.topic) : undefined;
      if (topic) {
        let stance = pickAmbientStance(this.tuning, rng);
        const poster = await this.ambient.lease(topic, stance, threadUsed, ctx.simNow, rng, r.language);
        const entry = poster ? this.ambient.findByHandle(poster.profile.handle) : undefined;
        if (poster && entry) {
          // 指定看法对氛围号同样硬性：指定不聊的不用；指定看法的把态度换进该看法允许的集合。
          const pin = pinFor(topic, entry.handle);
          if (pin === 'silent') {
            this.store.advanceCascadeReaction(r.id, 'aborted');
            return;
          }
          if (pin && !pin.stances.includes(stance)) stance = pin.stances[Math.floor(rng() * pin.stances.length)]!;
          const accepted = this.replyBatch.collectAmbient(entry, poster, parent, stance, r.topic!, ctx, branchRef);
          this.store.advanceCascadeReaction(r.id, accepted ? 'done' : 'aborted');
          return;
        }
      }
      this.store.advanceCascadeReaction(r.id, 'aborted'); // 凑不出说话人 → 这条反应作罢（不重排）
      return;
    }

    // 无 batch 模型：pure_sim 退老路（内容来源→模板兜底）；氛围位冷着。
    if (reactor) {
      const res = await renderAndCommitReply(reactor, parent, ctx, rng);
      if (res) {
        this.store.advanceCascadeReaction(r.id, 'done');
        maybeBranchReaction(this.store, this.tuning, rng, r, res.id, ctx.simNow);
        return;
      }
    }
    this.store.advanceCascadeReaction(r.id, 'aborted');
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
   * （stancesForAccount 非空即相容——作者指定的看法优先于圈子推断，指定不聊的排除；
   * 具体立场由 decideReplyIntent 决、被指定者随后钳进看法允许集）。half_llm 占线的排除。
   * simOnly=true 时只挑 pure_sim（poolOnly 填充位不值得动用半 LLM 的实时生成）。
   */
  private pickDrivenReactor(topicName: string | undefined, threadUsed: Set<string>, wantLang: string, rng: () => number, simOnly = false): Entity | null {
    const topic = topicName ? this.topics.get(topicName) : undefined;
    if (!topic) return null; // 无注册话题 → 无从判相容
    const cands = [...this.entityMap.values()].filter((e) => {
      const dm = e.profile.drivingMode;
      if (dm !== 'pure_sim' && dm !== 'half_llm') return false;
      if (simOnly && dm !== 'pure_sim') return false;
      if (!e.auth?.token) return false;
      if (threadUsed.has(e.profile.userId)) return false;
      if (usesLlmContent(e) && e.flags.agentBusy) return false; // 半 LLM 占线不派活
      if ((e.profile.language ?? wantLang) !== wantLang) return false;
      return stancesForAccount(topic, e.profile.handle, e.profile.factions, e.profile.interests, this.rivals).stances.length > 0;
    });
    return cands.length ? cands[Math.floor(rng() * cands.length)] ?? null : null;
  }

  /**
   * 光环通用反应的说话人（无话题/无立场要求，有 token、本串没用过、语言对）：
   * mode='half_llm' 挑不占线的半 LLM（mid/high 通用位的实时正经回复）；mode='pure_sim' 挑底噪号（模板）。
   * 氛围号不走此路（非 Entity，无内态）。
   */
  private pickGenericReactor(threadUsed: Set<string>, wantLang: string, rng: () => number, mode: 'pure_sim' | 'half_llm'): Entity | null {
    const cands = [...this.entityMap.values()].filter((e) => {
      if (e.profile.drivingMode !== mode) return false;
      if (mode === 'half_llm' && e.flags.agentBusy) return false;
      if (!e.auth?.token) return false;
      if (threadUsed.has(e.profile.userId)) return false;
      if ((e.profile.language ?? wantLang) !== wantLang) return false;
      return true;
    });
    return cands.length ? cands[Math.floor(rng() * cands.length)] ?? null : null;
  }
}
