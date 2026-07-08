import { INVENTORY_STANCES, type InventoryStance } from '@socialsim/shared';
import type { Entity, System, TickContext } from '../ecs/types.js';
import type { ApiClient } from '../api-client.js';
import type { TuningService } from '../tuning/tuning-service.js';
import type { TraceSink } from '../trace/trace-sink.js';
import type { NpcStateStore } from '../state/npc-state-store.js';
import type { WorldRuntime } from './sm/world-runtime.js';
import type { FactionRivals } from './sm/faction-rivals.js';
import { TopicRegistry, allowedStancesFor, topicRelationOf, type TopicInfo } from './sm/topic-registry.js';
import { commitPost, type CommitCtx, type CommitSpec, type Poster } from './sm/commit.js';
import { modeForIntent } from './sm/content.js';
import { scheduleCascadeForPost } from './sm/cascade.js';
import { classifyTier } from './sm/attention.js';
import { req } from './sm/util.js';
import type { AmbientRoster } from '../ambient/ambient-roster.js';
import { logger } from '../logger.js';

interface ChatterTuning {
  enabled: boolean;
  minHeat: number;
  topicGapSimMin: { min: number; max: number };
  accountTopicGapSimMin: number;
  maxPerTickPerWorld: number;
}

/**
 * 活跃话题散装顶层帖发布器（设计 m5-content-production.md §3.5「大量松散的个人发言、各账号也聊两句」+ §4 晚绑定）。
 *
 * 病根修复（L5-5 活验收暴露、与 L5-3b 同源）：活跃/热门话题的散装顶层帖库存若只靠"每个号自己刷时间线领"
 * 的拉取式消费，一旦够资格的状态机号太少，就会被单一账号反反复复领同话题的不同条目发出去——一个号把一个
 * 话题的顶层帖发个够，出戏。故把活跃话题(topical)的散装顶层帖从拉取改为**引擎推送式**（拉取路径见
 * inventory-content-source 已排除 topical）：
 *  - **错峰**：同一话题的散装帖之间隔一段模拟时间（topicGapSimMin），不一天冒一堆。
 *  - **状态机号优先 → 氛围号补位**（同 package-publisher 挑人）：够资格（受众交集 + 立场门）、且近期没发过此话题
 *    （accountTopicGapSimMin 内）的账号才用；状态机号不够才现造/租氛围号补位。
 *  - **宁缺毋滥**：一个合适账号都凑不出 → 这轮不发（绝不硬塞给一个号狂发）。
 *
 * 长青话题不走此路（由正常账号拉取式慢慢发，见 inventory-content-source 的 per-账号-per-话题 节流）。
 * 状态在内存（错峰计时 + per-话题近期作者），随世界会话重建；无需持久化（散装帖不像打包串要跨重启续发）。
 */
export class ActiveTopicChatter implements System {
  readonly name = 'ActiveTopicChatter';
  /** 每话题下次可发散装帖的模拟时间（错峰）。 */
  private nextAtSimByTopic = new Map<string, number>();
  /** 每话题近期发过散装帖的作者（userId → simTime），窗口 = accountTopicGapSimMin，防同号反复。 */
  private recentByTopic = new Map<string, Array<{ userId: string; sim: number }>>();

  constructor(
    private api: ApiClient,
    private tuning: TuningService,
    private store: NpcStateStore,
    private trace: TraceSink,
    private runtime: WorldRuntime,
    private entityMap: Map<string, Entity>,
    private rivals: FactionRivals,
    private topics: TopicRegistry,
    private ambient: AmbientRoster,
    private defaultLanguage: string,
  ) {}

  async update(_entities: Entity[], tick: TickContext): Promise<void> {
    const cfg = req<ChatterTuning>(this.tuning, 'inventory.looseChatter');
    if (!cfg.enabled) return;
    const simNow = tick.simTime;
    const rng = this.runtime.rngFor('active-chatter', tick.tickNumber);
    let emitted = 0;
    for (const topic of this.topics.all()) {
      if (emitted >= cfg.maxPerTickPerWorld) break;
      if (topic.lifespan !== 'topical') continue; // 只对活跃/热门话题
      if (topic.heat < cfg.minHeat) continue;
      const nextAt = this.nextAtSimByTopic.get(topic.name) ?? 0;
      if (nextAt > simNow) continue; // 错峰未到
      const ok = await this.emitOne(topic, simNow, rng, cfg);
      // 无论发没发出，都错峰到下次（宁缺毋滥也不每 tick 重试）。
      const gap = cfg.topicGapSimMin;
      this.nextAtSimByTopic.set(topic.name, simNow + (gap.min + rng() * Math.max(0, gap.max - gap.min)) * 60_000);
      if (ok) emitted++;
    }
    this.ambient.persist();
  }

  /** 给一个活跃话题发一条散装顶层帖（挑人+领货+落地）；凑不出合适账号返回 false（宁缺毋滥）。 */
  private async emitOne(topic: TopicInfo, simNow: number, rng: () => number, cfg: ChatterTuning): Promise<boolean> {
    // 近期作者窗口（防同号反复发此话题）。
    const windowMs = cfg.accountTopicGapSimMin * 60_000;
    const recent = (this.recentByTopic.get(topic.name) ?? []).filter((r) => simNow - r.sim < windowMs);
    this.recentByTopic.set(topic.name, recent);
    const usedIds = new Set(recent.map((r) => r.userId));

    const reuseMs = req<number>(this.tuning, 'inventory.reuseIntervalSimMin') * 60_000;
    const maxUses = req<number>(this.tuning, 'inventory.maxUses');
    const leasable = this.store.listLeasableInventory(topic.name, 'standalone', INVENTORY_STANCES, simNow, reuseMs, this.defaultLanguage);
    if (!leasable.length) return false;

    // 逐条试（随机序）：给这条的立场挑一个够资格、近期没发过此话题的发布者。
    for (const item of shuffled(leasable, rng)) {
      const publisher = await this.pickPublisher(topic, item.stance, usedIds, simNow, rng, item.language);
      if (!publisher) continue;
      this.store.markInventoryUse(item.id, simNow, maxUses);
      // 散装帖档位：非核心号(低基础) + 活跃话题热度 → 经 classifyTier 抬到 mid（§5.4）。
      const tier = classifyTier({ drivingMode: 'ambient', topicHeat: topic.heat }, this.tuning);
      const spec: CommitSpec = {
        text: item.text,
        shape: 'standalone',
        scene: topic.name,
        topic: { scene: topic.name, bindings: {} },
        source: 'inventory',
        attentionTier: tier,
        ...(item.stance !== 'neutral' ? { mode: modeForIntent(item.stance, this.tuning), intent: item.stance } : {}),
      };
      const cctx: CommitCtx = { api: this.api, tuning: this.tuning, store: this.store, trace: this.trace, runtime: this.runtime, simNow, log: (m) => logger.info(m) };
      const r = await commitPost(publisher, spec, cctx);
      if (!r) continue; // 发布失败（token 等）→ 试下一条
      recent.push({ userId: publisher.profile.userId, sim: simNow });
      this.ambient.recordPublished(publisher.profile.userId, item.text); // 册内号补记发言摘录（非册内静默忽略）
      // 给这条散装帖排级联回复（mid 档 1~2 条，陆续到达）。
      scheduleCascadeForPost({
        store: this.store, tuning: this.tuning, rng, simNow, tier, rootPostId: r.id, topic: topic.name,
        ...(item.language ? { language: item.language } : this.defaultLanguage ? { language: this.defaultLanguage } : {}),
      });
      logger.info(`💬 散装顶层帖「${topic.name}」by ${publisher.profile.displayName}：「${item.text}」`);
      return true;
    }
    return false; // 凑不出合适账号：宁缺毋滥
  }

  /**
   * 挑发布者：先够条件的状态机号（pure_sim + 已登录 + 立场门放行 + 语言对 + 近期没发过此话题），
   * 不够才氛围号名册补位（含冷却/防翻脸/现造）。都凑不出返回 null。
   */
  private async pickPublisher(topic: TopicInfo, stance: InventoryStance, usedIds: Set<string>, simNow: number, rng: () => number, language?: string): Promise<Poster | null> {
    const wantLang = language ?? this.defaultLanguage;
    const sm = [...this.entityMap.values()].filter((e) => {
      if (e.profile.drivingMode !== 'pure_sim' || !e.auth?.token) return false;
      if (usedIds.has(e.profile.userId)) return false;
      if ((e.profile.language ?? this.defaultLanguage) !== wantLang) return false;
      const rel = topicRelationOf(topic, e.profile.factions, e.profile.interests, this.rivals);
      return allowedStancesFor(rel).includes(stance);
    });
    if (sm.length) return sm[Math.floor(rng() * sm.length)] ?? null;
    return this.ambient.lease(topic, stance, usedIds, simNow, rng, language);
  }
}

function shuffled<T>(arr: T[], rng: () => number): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}
