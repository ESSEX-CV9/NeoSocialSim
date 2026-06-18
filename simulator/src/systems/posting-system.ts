import { consumesPools, type LoadedPools, type Pool } from '@socialsim/shared';
import type { System, Entity, TickContext } from '../ecs/types.js';
import type { ApiClient } from '../api-client.js';
import type { TraceSink } from '../trace/trace-sink.js';
import type { TuningService } from '../tuning/tuning-service.js';
import { assembleDetailed, poolsForShape, seededRng, weightedPick } from '../content-pool/assembler.js';
import { logger } from '../logger.js';

/**
 * 顶层发帖系统（确定性，零 LLM）。发帖是**主动**动作，由"频率 + 概率"控制（见 docs/m5-npc-model.md）：
 * - 频率：按 `postsPerActiveDay` 与活跃曲线算出"多久冒一次发帖念头"（scheduleNext）。
 * - 概率：每次念头到点，按 `postRealizeProb` 决定这次真不真发（潜水型 = 高频率低兑现）。
 * 念头兑现后，按 NPC 驱动模式 + poolAffinities 选池 → 组装引擎产文 → 发 standalone 帖 → 吐轨迹。
 *
 * 选池准用门槛按驱动模式（见 docs/m5-account-model.md）：仅吃内容池的模式（确定性阶段=纯模拟器）在此发帖；
 * 半 LLM / 纯 LLM 内容由 LLM 生成、不走本系统，待 LLM 行为层接入。取不到内容则跳过本次、不崩。
 */
export class PostingSystem implements System {
  name = 'PostingSystem';

  constructor(
    private api: ApiClient,
    /** 内容池提供者：每次取最新，支持文件改动后热重载（见 simulator 的 fs watch）。 */
    private getPools: () => LoadedPools,
    private tuning: TuningService,
    private trace: TraceSink,
  ) {}

  async update(entities: Entity[], ctx: TickContext): Promise<void> {
    const hour = new Date(ctx.simTime).getHours();
    for (const entity of entities) {
      if (!entity.auth) continue;
      const intensity = entity.schedule.activeHours[hour] ?? 0;
      if (intensity <= 0) continue; // 该小时离线，不冒发帖念头
      if (entity.schedule.nextActionAt === 0) {
        this.scheduleNext(entity, ctx); // 预热：开局先排程，避免所有号同 tick 齐发
        continue;
      }
      if (ctx.simTime < entity.schedule.nextActionAt) continue;
      await this.tryPost(entity, ctx);
      this.scheduleNext(entity, ctx);
    }
  }

  /** 念头到点：先按兑现率掷"这次发不发"，再选池组装发帖。 */
  private async tryPost(entity: Entity, ctx: TickContext): Promise<void> {
    if (Math.random() >= entity.behavior.postRealizeProb) return; // 有念头但这次没发

    // 每帖一个种子化 RNG：同一（账号, tick）可复现，跨账号/tick 有变化。
    const rng = seededRng((hashStr(entity.profile.handle) ^ (ctx.tickNumber * 0x9e3779b1)) >>> 0);

    const pool = this.selectPool(entity, rng);
    if (!pool) return;

    const result = assembleDetailed(pool, {
      pools: this.getPools(),
      rng,
      exprVarDefault: this.tuning.get<number>('pools.exprVarDefault'),
      optionalProb: this.tuning.get<number>('pools.optionalProb'),
      vars: {},
    });
    if (!result) return;

    try {
      const posted = await this.api.createPost(entity.auth!.token, result.text);
      logger.info(`[${entity.profile.handle}] posted: "${result.text.slice(0, 40)}" (id ${posted.id}, pool ${pool.id})`);
      this.trace.emit({
        at: Date.now(),
        simTime: ctx.simTime,
        entity: entity.profile.handle,
        action: 'post',
        shape: 'standalone',
        activityState: null,
        intent: 'earnest',
        poolId: pool.id,
        entryId: `${result.grammar}｜${result.fragments.join('+')}`,
        mediaAttached: false,
        targetPostId: null,
        postId: posted.id,
      });
    } catch (err) {
      logger.error(`[${entity.profile.handle}] post failed:`, err);
    }
  }

  /**
   * 选池两层（见 docs/m5-account-model.md）：
   * 0. 模式门：仅吃内容池的驱动模式（纯模拟器）在本系统发帖；其余（半/纯 LLM）跳过。
   * 1. 准用门槛：按 `形态=standalone` + 池的 `allowedModes` 勾没勾本号驱动模式筛候选（没勾 = 不准用）。
   * 2. 偏好权重：在准用池里按 poolAffinities 加权挑；无亲和数据时走中性默认权重（≈均匀）。
   */
  private selectPool(entity: Entity, rng: () => number): Pool | null {
    const mode = entity.profile.drivingMode;
    if (!consumesPools(mode)) return null;
    const candidates = poolsForShape(this.getPools().pools, 'standalone').filter((p) => p.allowedModes?.includes(mode));
    if (!candidates.length) return null;
    const aff = entity.profile.poolAffinities;
    const fallback = this.tuning.get<number>('pools.defaultAffinity') ?? 0.3;
    return weightedPick(candidates, (p) => this.affinityWeight(p, aff, fallback), rng);
  }

  /**
   * 池的亲和权重（按维度相乘，使作品 / 模式 等多个轴能独立设并组合，见 docs/m5-npc-model.md）：
   * - 若对 pool.id 设了显式权重，直接用它（逐池精确覆盖）。
   * - 否则取该池各维度值在亲和表里的权重之积（如 作品=原神(1) × 模式=挑衅(0) = 0 → 不发原神挑衅）；
   *   未在亲和表里出现的维度值按中性 1 计（无偏好不惩罚）。
   * - 该池没有任何维度命中亲和表 → 用中性默认（轻微下调未知池）。
   * 这样"喜欢原神但不发挑衅"得以表达——取最大值时做不到（作品命中即封顶、模式压不下去）。
   */
  private affinityWeight(pool: Pool, aff: Record<string, number> | undefined, fallback: number): number {
    if (!aff) return 1;
    if (aff[pool.id] !== undefined) return aff[pool.id]!;
    let weight = 1;
    let matched = false;
    for (const v of Object.values(pool.dimensions)) {
      const a = aff[v];
      if (a !== undefined) { weight *= a; matched = true; }
    }
    return matched ? weight : fallback;
  }

  /** 排下次发帖念头：间隔 = 每日加权活跃分钟 / 每日发帖念头数，带 0.5–1.5 抖动。 */
  private scheduleNext(entity: Entity, ctx: TickContext): void {
    const ppd = Math.max(0.1, entity.behavior.postsPerActiveDay);
    const activeMin = entity.schedule.activeHours.reduce((s, v) => s + v, 0) * 60;
    const perOppMin = (activeMin > 0 ? activeMin : 24 * 60) / ppd;
    const jitter = 0.5 + Math.random();
    entity.schedule.nextActionAt = ctx.simTime + perOppMin * 60_000 * jitter;
  }
}

/** 稳定字符串哈希（FNV-1a 变体），用于派生种子。 */
function hashStr(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}
