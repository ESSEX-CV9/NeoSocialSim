import type { LoadedPools, Pool } from '@socialsim/shared';
import type { Entity, System, TickContext } from '../ecs/types.js';
import type { ApiClient } from '../api-client.js';
import type { TuningService } from '../tuning/tuning-service.js';
import type { TraceSink } from '../trace/trace-sink.js';
import type { NpcStateStore } from '../state/npc-state-store.js';
import type { WorldRuntime } from './sm/world-runtime.js';
import type { AmbientRoster } from '../ambient/ambient-roster.js';
import { assembleDetailed, poolShape } from '../content-pool/assembler.js';
import { bindPoolToTopic, pickTopic } from './sm/content.js';
import { commitPost, type CommitCtx, type CommitSpec } from './sm/commit.js';
import { scheduleCascadeForPost } from './sm/cascade.js';
import { classifyTier } from './sm/attention.js';
import { isActiveAt } from './sm/cast.js';
import { req } from './sm/util.js';
import { logger } from '../logger.js';

/**
 * 氛围号一般顶层水贴（清单 #13，docs/m5-ambient-population.md 的长尾底噪补全）：
 * 让人口册氛围号偶尔发一条**非话题的日常水贴**（零 LLM、内容池模板拼装）——不必为每个题材
 * 专配 pure_sim 号也能让时间线有生活气息。与库存顶层帖（LLM 写、AmbientOwnerPublisher 发）互补。
 *
 * 三道闸，缺省全关/不产：
 *  ① `ambient.topLevelPostsPerTickPerAccount`（默认 0=关）——每 tick 每个可用氛围号发一条的概率；
 *  ② 池子 opt-in——只从 `allowedModes` 含 'ambient' 的顶层帖池组装，世界没配即无产出；
 *  ③ pace 桶低优先级（source='pool'）——桶紧张时水贴让位给已付费内容，绝不挤占。
 * 账号纪律沿人口册：冷却（listForCast 已滤）+ 活跃时段 + 低曝光优先 + 露脸记账。
 * 组装不带说话人（氛围号无 alignment，片段等权）；发什么话题由池子自己的维度定。
 */
export class AmbientChatter implements System {
  readonly name = 'AmbientChatter';

  constructor(
    private api: ApiClient,
    private tuning: TuningService,
    private store: NpcStateStore,
    private trace: TraceSink,
    private runtime: WorldRuntime,
    private pools: () => LoadedPools,
    private ambient: AmbientRoster,
  ) {}

  async update(_entities: Entity[], tick: TickContext): Promise<void> {
    const rate = req<number>(this.tuning, 'ambient.topLevelPostsPerTickPerAccount');
    if (rate <= 0) return;
    const candidates = this.candidatePools();
    if (!candidates.length) return; // 世界没配 ambient 池 → 行为不变
    const simNow = tick.simTime;
    const rng = this.runtime.rngFor('ambient-chatter', tick.tickNumber);

    // 冷却/语言由名册滤（低曝光优先），活跃时段在此处查；每号独立掷骰。
    const entries = this.ambient.listForCast(this.ambient.getDefaultLanguage(), simNow, Number.MAX_SAFE_INTEGER);
    for (const entry of entries) {
      if (!isActiveAt(entry.activity, simNow, this.tuning)) continue;
      if (rng() >= rate) continue;
      const poster = this.ambient.posterOf(entry.userId);
      if (!poster) continue;

      const pool = candidates[Math.floor(rng() * candidates.length)]!;
      const topic = pickTopic(pool, rng);
      const scene = pool.dimensions['作品'];
      const noveltyWindowMs = req<number>(this.tuning, 'pools.noveltyWindowMs');
      const res = assembleDetailed(bindPoolToTopic(pool, topic), {
        pools: this.pools(),
        rng,
        exprVarDefault: req<number>(this.tuning, 'pools.exprVarDefault'),
        optionalProb: req<number>(this.tuning, 'pools.optionalProb'),
        // novelty 降权接世界账本：水贴是复读最高危的路径（同池同模板高频抽）。
        recentlyUsed: (t) => this.runtime.fragmentUsedWithin(t, simNow, noveltyWindowMs),
        noveltyPenalty: req<number>(this.tuning, 'pools.noveltyPenalty'),
        ...(scene ? { topic: scene } : {}),
      });
      if (!res) continue;
      this.runtime.noteFragmentsUsed(res.fragments, simNow, noveltyWindowMs);
      const tier = classifyTier({ drivingMode: 'ambient', topicHeat: this.runtime.sceneHeatOf(scene) }, this.tuning);
      const spec: CommitSpec = {
        text: res.text,
        shape: 'standalone',
        source: 'pool',
        poolId: pool.id,
        grammar: res.grammar,
        attentionTier: tier,
        ...(scene ? { scene } : {}),
        ...(pool.dimensions['模式'] ? { mode: pool.dimensions['模式'] } : {}),
        ...(topic ? { topic } : {}),
      };
      const cctx: CommitCtx = { api: this.api, tuning: this.tuning, store: this.store, trace: this.trace, runtime: this.runtime, simNow, log: (m) => logger.info(m) };
      const r = await commitPost(poster, spec, cctx);
      if (!r) continue; // pace 桶让位/发布失败：这轮算了，下 tick 再掷
      this.ambient.markUsed(entry.userId, simNow);
      this.ambient.recordPublished(entry.userId, res.text);
      scheduleCascadeForPost({
        store: this.store, tuning: this.tuning, rng, simNow, tier, rootPostId: r.id,
        ...(scene !== undefined ? { topic: scene } : {}),
        ...(entry.language ? { language: entry.language } : {}),
      });
      logger.info(`🫧 氛围水贴 by ${poster.profile.displayName}：「${res.text}」`);
    }
    this.ambient.persist();
  }

  /** 可供水贴组装的池：顶层帖形态 + allowedModes 显式含 'ambient'（作者 opt-in，缺省谁也不产）。 */
  private candidatePools(): Pool[] {
    return this.pools().pools.filter((p) => poolShape(p) === 'standalone' && p.allowedModes?.includes('ambient') === true);
  }
}
