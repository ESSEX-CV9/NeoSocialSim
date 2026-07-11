import type { LoadedPools } from '@socialsim/shared';
import type { TuningService } from '../tuning/tuning-service.js';
import type { NpcStateStore, InflatablePost } from '../state/npc-state-store.js';
import type { ApiClient } from '../api-client.js';
import type { Entity, System, TickContext } from '../ecs/types.js';
import type { TopicRegistry } from './sm/topic-registry.js';
import type { AmbientRoster } from '../ambient/ambient-roster.js';
import type { WorldRuntime } from './sm/world-runtime.js';
import { pickAmbientStance } from './sm/cast.js';
import { assembleFrom, bindPoolToTopic, modeForIntent, selectPool } from './sm/content.js';
import { SIM_MS_PER_HOUR, req } from './sm/util.js';
import { inflatedTarget, type CountsFormulaTuning } from './counts-formula.js';
import { judgeDeadPost } from './dead-post.js';
import { logger } from '../logger.js';

/**
 * 计数注水写回（设计 docs/llm-layer/m5-content-production.md §5.3 + m5-npc-state-machine.md 计数注水）。
 *
 * 真站显示的赞/浏览/转发数 = 真实互动 + 注水。注水是"显示时该有多少"的目标值（累计），
 * 由公式按账号粉丝盘子/话题热度/真实互动/帖龄算出（counts-formula.ts）。本 System 周期性把
 * 目标与"已注入量"（sim_post_meta.injected_*）求正增量，经 admin 增量接口写进 world.db 计数列，
 * 再回写累计——**只增收敛、幂等**（公式单调增长 → 增量恒 ≥0，反复跑不重复灌）。
 *
 * 同时把每个驱动账号的合成粉丝盘子绝对推送到真站（主页显示粉丝数 = 真实关注 + 注入）。
 *
 * 只灌顶层帖（listInflatablePosts 已按 root_id = post_id 过滤），回复保持真实数。
 * 速度倍率只用**真实**互动（真站计数减去已注入量），否则注水会自我循环放大。
 * 真实时间节流（写回是运营 I/O，非业务时间）；只处理活跃窗口内的帖（老帖已饱和冻结、增量≈0）。
 */
export class CountsWriteback implements System {
  readonly name = 'CountsWriteback';
  private lastCheckRealMs = 0;
  /** 上次推送到真站的粉丝数（跳过无变化的推送）。 */
  private lastPushedFollowers = new Map<string, number>();

  constructor(
    private tuning: TuningService,
    private store: NpcStateStore,
    private api: ApiClient,
    private adminToken: string,
    /** 折叠回复实体化依赖（方案乙）：缺任一则只注数字不实体化（冒烟隔离/降级安全）。 */
    private topics: TopicRegistry | null = null,
    private ambient: AmbientRoster | null = null,
    private runtime: WorldRuntime | null = null,
    private worldLanguage = 'zh',
    /** 内容池提供者（折叠回复的模板拼装源；v2 回复库存退役后折叠货源=零成本模板）。 */
    private getPools: (() => LoadedPools) | null = null,
  ) {}

  async update(entities: Entity[], tick: TickContext): Promise<void> {
    const interval = req<number>(this.tuning, 'counts.writebackIntervalRealMs');
    const now = Date.now();
    if (now - this.lastCheckRealMs < interval) return;
    this.lastCheckRealMs = now;
    if (!entities.length) return;

    const byId = new Map<string, Entity>(entities.map((e) => [e.profile.userId, e]));

    // 一、合成粉丝盘子绝对推送（幂等；跳过与上次相同的）。
    for (const e of entities) {
      const fol = Math.round(e.flags.syntheticFollowers);
      if (this.lastPushedFollowers.get(e.profile.userId) === fol) continue;
      try {
        await this.api.adminSetFollowerCount(this.adminToken, e.profile.userId, fol);
        this.lastPushedFollowers.set(e.profile.userId, fol);
      } catch (err) {
        logger.warn(`合成粉丝推送失败 @${e.profile.handle}: ${String(err)}`);
      }
    }

    // 二、顶层帖计数注水。
    const c = req<CountsFormulaTuning>(this.tuning, 'counts');
    const ri = req<{ enabled: boolean; minRealFloor: number; sliceFrac: number; maxSlice: number }>(this.tuning, 'counts.replyInject');
    const windowHours = req<number>(this.tuning, 'counts.activeWindowSimHours');
    const maxPosts = req<number>(this.tuning, 'counts.writebackMaxPostsPerRun');
    const windowStart = tick.simTime - windowHours * SIM_MS_PER_HOUR;
    const posts = this.store.listInflatablePosts(windowStart, maxPosts);
    if (posts.length === maxPosts) {
      logger.info(`计数注水：本轮处理上限 ${maxPosts} 帖已满，更早的帖顺延下轮`);
    }

    // 按作者分组，每作者一次 getUserPosts 拿真实计数（减少请求）。
    const byAuthor = new Map<string, InflatablePost[]>();
    for (const p of posts) {
      const arr = byAuthor.get(p.authorId);
      if (arr) arr.push(p);
      else byAuthor.set(p.authorId, [p]);
    }

    for (const [authorId, authorPosts] of byAuthor) {
      const entity = byId.get(authorId);
      if (!entity?.auth?.token) continue; // 非驱动实体（如纯氛围号）不注水
      const followers = entity.flags.syntheticFollowers;

      // 真实计数：拉作者近帖，按 id 建映射（拉不到的老帖当真实 0，已近饱和无妨）。
      const realCounts = new Map<string, { likes: number; replies: number }>();
      try {
        const res = await this.api.getUserPosts(entity.profile.handle, entity.auth.token, Math.min(authorPosts.length + 5, 50));
        for (const it of res.items as Array<{ id: string; likeCount?: number; replyCount?: number }>) {
          realCounts.set(String(it.id), { likes: it.likeCount ?? 0, replies: it.replyCount ?? 0 });
        }
      } catch (err) {
        logger.warn(`计数注水取真实计数失败 @${entity.profile.handle}: ${String(err)}`);
      }

      for (const p of authorPosts) {
        const rc = realCounts.get(p.postId);
        // 速度倍率/垫底只吃真实互动：真站计数含已注入部分，须减去才不自我放大（回复同赞）。
        const realLikes = Math.max(0, (rc?.likes ?? 0) - p.injectedLikes);
        const realReplies = Math.max(0, (rc?.replies ?? 0) - p.injectedReplies);
        const ageSimMs = tick.simTime - p.createdAtSim;
        // 死帖判定（注水不算"有人理"）：在注水增量判空前先做，冷帖也照判。
        judgeDeadPost(entity, p.postId, ageSimMs, realLikes, realReplies, tick.simTime, this.tuning);
        const target = inflatedTarget(
          { followers, birthSceneHeat: p.birthSceneHeat, realLikes, realReplies, ageSimMs, postId: p.postId },
          c,
        );
        const dViews = Math.max(0, target.views - p.injectedViews);
        const dLikes = Math.max(0, target.likes - p.injectedLikes);
        const dReposts = Math.max(0, target.reposts - p.injectedReposts);
        // 回复数注水（§5.3）：仅高档串根、真实回复够垫底，只盖一小截「被折叠的更多回复」；低/中档永不注、只增收敛。
        let injectedRepliesAbs = p.injectedReplies;
        if (ri.enabled && p.attentionTier === 'high' && realReplies >= ri.minRealFloor) {
          const slice = Math.min(Math.round(realReplies * ri.sliceFrac), ri.maxSlice);
          injectedRepliesAbs = Math.max(p.injectedReplies, slice); // 只增不减（避免与真站计数脱同步）
        }
        const dReplies = Math.max(0, injectedRepliesAbs - p.injectedReplies);
        if (dViews === 0 && dLikes === 0 && dReposts === 0 && dReplies === 0) continue;
        try {
          await this.api.adminUpdateCounts(this.adminToken, p.postId, {
            ...(dViews > 0 ? { viewCount: dViews } : {}),
            ...(dLikes > 0 ? { likeCount: dLikes } : {}),
            ...(dReposts > 0 ? { repostCount: dReposts } : {}),
            ...(dReplies > 0 ? { replyCount: dReplies } : {}),
          });
          this.store.setInjectedCounts(p.postId, target.likes, target.views, target.reposts, injectedRepliesAbs);
          if (dReplies > 0) await this.materializeFolded(p, dReplies, tick);
        } catch (err) {
          logger.warn(`计数注水写回失败 ${p.postId}: ${String(err)}`);
        }
      }
    }
  }

  /**
   * 折叠回复实体化（方案乙，v2 换模板源）：把刚注入的回复数变成"点开折叠区真能看到"的凑数帖——
   * 氛围号出面、正文由模板池零成本拼装（折叠区是"显得还有很多回复"的填充位，AI 写的真回复
   * 用完了才轮到它，正对模板的定位），经 admin 代理以 folded 标记发出（不加父帖回复数、
   * 不进常规回复列表、不发通知、不进级联）。世界没有 reply 模板池/帖无话题标记就少发（宁缺毋滥）：
   * 数字仍是显示数；每轮每帖实体化条数受 counts.replyInject.maxFoldedPerRound 封顶。
   */
  private async materializeFolded(p: InflatablePost, dReplies: number, tick: TickContext): Promise<void> {
    if (!this.topics || !this.ambient || !this.runtime || !this.getPools || !p.topic) return;
    const topicInfo = this.topics.get(p.topic);
    if (!topicInfo) return;
    const maxPerRound = req<number>(this.tuning, 'counts.replyInject.maxFoldedPerRound');
    const n = Math.min(dReplies, maxPerRound);
    if (n <= 0) return;
    const pools = this.getPools();
    const rng = this.runtime.rngFor(`folded:${p.postId}`, tick.tickNumber);
    const used = new Set<string>();
    let made = 0;
    for (let i = 0; i < n; i++) {
      const stance = pickAmbientStance(this.tuning, rng);
      const text = this.assembleFoldedText(p.topic, stance, pools, rng, tick.simTime);
      if (!text) break; // 无可用 reply 模板池：宁缺毋滥（数字仍是显示数）
      const poster = await this.ambient.lease(topicInfo, stance, used, tick.simTime, rng, this.worldLanguage);
      if (!poster) break;
      try {
        await this.api.adminCreatePost(this.adminToken, {
          authorId: poster.profile.userId,
          content: text,
          replyToId: p.postId,
          folded: true,
        });
        used.add(poster.profile.userId);
        this.ambient.recordPublished(poster.profile.userId, text); // 补记发言摘录（折叠帖也是它说过的话）
        made++;
      } catch (err) {
        logger.warn(`折叠回复发出失败 ${p.postId}: ${String(err)}`);
        break;
      }
    }
    if (made > 0) {
      this.ambient.persist();
      logger.info(`🫥 折叠回复实体化 ${p.postId}：+${made} 条（注入 ${dReplies}）`);
    }
  }

  /** 模板拼一条折叠回复正文（氛围号无实体——用中性模板替身走选池/组装；选不出返回 null）。 */
  private assembleFoldedText(topicName: string, stance: ReturnType<typeof pickAmbientStance>, pools: LoadedPools, rng: () => number, simNow: number): string | null {
    const mode = stance === 'neutral' ? undefined : modeForIntent(stance, this.tuning);
    const pool = selectPool(foldedStubEntity(), 'reply', mode, rng, pools, this.tuning);
    if (!pool) return null;
    const content = assembleFrom(foldedStubEntity(), bindPoolToTopic(pool, { scene: topicName, bindings: { 话题: topicName } }), rng, pools, this.tuning,
      { topic: topicName, ...(this.runtime ? { runtime: this.runtime, simNow } : {}) });
    return content?.text ?? null;
  }
}

/** 折叠回复的模板替身：中性性格的 pure_sim 形参（选池按 allowedModes=pure_sim 的池走，与底噪同货架）。 */
function foldedStubEntity(): Entity {
  return {
    profile: {
      userId: '0', handle: 'folded', displayName: 'folded', drivingMode: 'pure_sim', degradePolicy: 'degrade',
      alignment: { lawfulness: 0, morality: 0 },
      persona: { slangDensity: 0.3 },
      archetype: 'regular', interests: [], factions: [], stances: {},
    },
  } as unknown as Entity;
}
