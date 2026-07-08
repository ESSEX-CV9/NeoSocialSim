import type { InventoryItemView } from '@socialsim/shared';
import type { Entity, System, TickContext } from '../ecs/types.js';
import type { ApiClient } from '../api-client.js';
import type { TuningService } from '../tuning/tuning-service.js';
import type { TraceSink } from '../trace/trace-sink.js';
import type { NpcStateStore } from '../state/npc-state-store.js';
import type { WorldRuntime } from './sm/world-runtime.js';
import { TopicRegistry } from './sm/topic-registry.js';
import { commitPost, type CommitCtx, type CommitSpec } from './sm/commit.js';
import { modeForIntent } from './sm/content.js';
import { scheduleCascadeForPost } from './sm/cascade.js';
import { classifyTier } from './sm/attention.js';
import { isActiveAt } from './sm/cast.js';
import { req } from './sm/util.js';
import type { AmbientRoster } from '../ambient/ambient-roster.js';
import { logger } from '../logger.js';

interface OwnerPublishTuning {
  enabled: boolean;
  topicGapSimMin: { min: number; max: number };
  maxPerTickPerWorld: number;
}

/**
 * 氛围主人发布器（v2 主人执行，设计 m5-content-production.md §4）：把**册内氛围号名下**的库存顶层帖
 * 到点让主人自己发出。条目与说话人在生成时已绑定，这里只决定**时机**——不换嘴：
 *  - **错峰**：同一话题的条目之间隔一段模拟时间（topicGapSimMin），不一天冒一堆；每 tick 全世界发布量封顶。
 *  - **主人不可用换条目不换嘴**：主人在冷却/不在活跃时段/登录失败 → 试同话题**别人的条目**；
 *    都不可用这轮不发（宁缺毋滥，绝不把条目转给别的账号）。
 *  - **一次性**：发出即退役（consumeInventory）；话题已退潮（不在注册表）的条目就地作废。
 *  - 账号级节流即人口册冷却（lastUsedAtSim 随名册落盘，重启不忘）——天然的跨话题总量闸。
 * pure_sim 状态机号名下的条目不经此（他们有作息，FSM Composing 到点自己领，见 inventory-content-source）。
 */
export class AmbientOwnerPublisher implements System {
  readonly name = 'AmbientOwnerPublisher';
  /** 每话题下次可发的模拟时间（错峰；内存态，重启后最多短暂聚簇一轮）。 */
  private nextAtSimByTopic = new Map<string, number>();

  constructor(
    private api: ApiClient,
    private tuning: TuningService,
    private store: NpcStateStore,
    private trace: TraceSink,
    private runtime: WorldRuntime,
    private entityMap: Map<string, Entity>,
    private topics: TopicRegistry,
    private ambient: AmbientRoster,
  ) {}

  async update(_entities: Entity[], tick: TickContext): Promise<void> {
    const cfg = req<OwnerPublishTuning>(this.tuning, 'inventory.ownerPublish');
    if (!cfg.enabled) return;
    const simNow = tick.simTime;
    const rng = this.runtime.rngFor('owner-publisher', tick.tickNumber);

    // 名下待发条目按话题分组（sim 主人的不归这里——他们自己到点领）。
    // 话题已退潮/被作者删除的条目在分组时就地作废（清理不占发布封顶，免得永远占着扫描窗）。
    const registryAlive = this.topics.all().length > 0; // 注册表整空多半是加载失败，不据此作废
    const byTopic = new Map<string, InventoryItemView[]>();
    for (const item of this.store.listUnpublishedOwnedStandalone()) {
      if (!item.ownerUserId || this.entityMap.has(item.ownerUserId)) continue;
      if (!this.topics.get(item.topic)) {
        if (registryAlive) {
          this.store.consumeInventory(item.id, simNow);
          logger.info(`氛围主人发布：话题「${item.topic}」已不在注册表，作废条目 #${item.id}`);
        }
        continue;
      }
      const slot = byTopic.get(item.topic) ?? [];
      slot.push(item);
      byTopic.set(item.topic, slot);
    }

    let emitted = 0;
    for (const [topicName, items] of byTopic) {
      if (emitted >= cfg.maxPerTickPerWorld) break;
      if ((this.nextAtSimByTopic.get(topicName) ?? 0) > simNow) continue; // 错峰未到
      const ok = await this.emitOne(items, simNow, rng);
      // 无论发没发出，都错峰到下次（宁缺毋滥也不每 tick 重试）。
      const gap = cfg.topicGapSimMin;
      this.nextAtSimByTopic.set(topicName, simNow + (gap.min + rng() * Math.max(0, gap.max - gap.min)) * 60_000);
      if (ok) emitted++;
    }
    this.ambient.persist();
  }

  /** 从一个话题的名下条目里发一条：逐条试（随机序）主人是否可用；都不可用返回 false。 */
  private async emitOne(items: InventoryItemView[], simNow: number, rng: () => number): Promise<boolean> {
    const reuseMs = req<number>(this.tuning, 'ambient.reuseIntervalSimMin') * 60_000;
    const anchorReuseMs = req<number>(this.tuning, 'ambient.anchorReuseIntervalSimMin') * 60_000;
    for (const item of shuffled(items, rng)) {
      const entry = item.ownerHandle ? this.ambient.findByHandle(item.ownerHandle) : undefined;
      if (!entry) continue; // 主人从册上消失（手工清理等）：条目留着不作废，等 tide 级数据修复
      if (entry.usedCount > 0 && entry.lastUsedAtSim + (entry.anchor ? anchorReuseMs : reuseMs) > simNow) continue; // 冷却
      if (!isActiveAt(entry.activity, simNow, this.tuning)) continue; // 不在活跃时段
      const poster = this.ambient.posterOf(entry.userId);
      if (!poster) continue; // 登录失败的号

      this.store.consumeInventory(item.id, simNow);
      const topic = this.topics.get(item.topic)!;
      const tier = classifyTier({ drivingMode: 'ambient', topicHeat: topic.heat }, this.tuning);
      const spec: CommitSpec = {
        text: item.text,
        shape: 'standalone',
        scene: item.topic,
        topic: { scene: item.topic, bindings: {} },
        source: 'inventory',
        attentionTier: tier,
        ...(item.stance !== 'neutral' ? { mode: modeForIntent(item.stance, this.tuning), intent: item.stance } : {}),
      };
      const cctx: CommitCtx = { api: this.api, tuning: this.tuning, store: this.store, trace: this.trace, runtime: this.runtime, simNow, log: (m) => logger.info(m) };
      const r = await commitPost(poster, spec, cctx);
      if (!r) return false; // 发布失败（网络/token）：条目已退役不复发（宁缺），本话题错峰到下次
      this.ambient.markUsed(entry.userId, simNow, topic, item.stance);
      this.ambient.recordPublished(entry.userId, item.text);
      scheduleCascadeForPost({
        store: this.store, tuning: this.tuning, rng, simNow, tier, rootPostId: r.id, topic: item.topic,
        ...(item.language ? { language: item.language } : {}),
      });
      logger.info(`💬 氛围主人发布「${item.topic}」by ${poster.profile.displayName}：「${item.text}」`);
      return true;
    }
    return false; // 各条目的主人都不可用：换条目已试尽，这轮不发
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
