import type { ApiClient } from '../api-client.js';
import type { Entity, System, TickContext } from '../ecs/types.js';
import type { TuningService } from '../tuning/tuning-service.js';
import type { NpcStateStore } from '../state/npc-state-store.js';
import { req } from './sm/util.js';
import { logger } from '../logger.js';

/** 世界级水位键：上次衰减结算的模拟时刻（world_kv，重启安全）。 */
const KV_LAST_DECAY = 'topicLifecycle.lastDecayAtSim';
/** 热度变化小于此值不写回（省 PATCH；下轮攒够了再写）。 */
const MIN_HEAT_DELTA = 0.005;

/**
 * 一时话题生命周期（设计 docs/llm-layer/m5-story-agent.md §6.2）：作者/剧情 agent 拨的热度是衰减的新起点——
 * - 升阶：emerging 且建立超过 topicLifecycle.riseSimHours → 自动拨 peak（server 打点 peakAt）；
 * - 衰减：heat 按模拟时间指数衰减（半衰期 topicLifecycle.halfLifeSimHours）；
 * - 退潮：heat 低于 topicLifecycle.retireThreshold → 自动拨 retired（既有清理链随注册表刷新触发：
 *   库存作废 / 氛围主人条目作废 / 打包队列清僵尸——全挂在"话题不在注册表"一个判定上，零新改动）。
 * 只管一时话题（topics 表本就只存一时话题；长期话题在文件夹、无阶段无衰减）。
 * 真实时间节流轮询（照 counts-writeback 姿势）；时钟暂停时模拟时间不走、衰减自然停。
 */
export class TopicLifecycle implements System {
  readonly name = 'TopicLifecycle';
  private lastCheckRealMs = 0;

  constructor(
    private tuning: TuningService,
    private store: NpcStateStore,
    private api: ApiClient,
    private adminToken: string,
  ) {}

  async update(_entities: Entity[], tick: TickContext): Promise<void> {
    const interval = req<number>(this.tuning, 'topicLifecycle.checkIntervalRealMs');
    const now = Date.now();
    if (now - this.lastCheckRealMs < interval) return;
    this.lastCheckRealMs = now;
    await this.settle(tick.simTime);
  }

  /** 结算一轮升阶/衰减/退潮（冒烟直调）。返回动过的话题数。 */
  async settle(simNow: number): Promise<number> {
    const halfLifeH = req<number>(this.tuning, 'topicLifecycle.halfLifeSimHours');
    const riseH = req<number>(this.tuning, 'topicLifecycle.riseSimHours');
    const retireThreshold = req<number>(this.tuning, 'topicLifecycle.retireThreshold');

    const lastRaw = this.store.getWorldKv(KV_LAST_DECAY);
    const last = lastRaw !== null ? Number(lastRaw) : NaN;
    if (!Number.isFinite(last)) {
      // 首轮只立基线不结算（避免把停机期间的模拟时间一口气当衰减吃掉——停机时钟也停，基线即当下）
      this.store.setWorldKv(KV_LAST_DECAY, String(simNow));
      return 0;
    }
    const elapsedH = (simNow - last) / 3_600_000;
    if (elapsedH <= 0) return 0;

    let topics: Array<{ id: number; title: string; heat: number; stage: string; createdAt: number }> = [];
    try {
      const data = (await this.api.getActiveTopics(this.adminToken)) as { topics: Array<Record<string, any>> };
      topics = (data.topics ?? []).map((t) => ({
        id: Number(t.id),
        title: String(t.title ?? ''),
        heat: typeof t.heat === 'number' ? t.heat : 0,
        stage: String(t.stage ?? ''),
        createdAt: typeof t.createdAt === 'number' ? t.createdAt : simNow,
      }));
    } catch (err) {
      logger.warn(`话题生命周期：话题列表获取失败（本轮跳过）：${String(err)}`);
      return 0; // 不推水位——下轮从同一基线重算，不丢衰减
    }

    const decay = Math.pow(0.5, elapsedH / halfLifeH);
    let touched = 0;
    for (const t of topics) {
      const newHeat = t.heat * decay;
      const fields: { heat?: number; stage?: string } = {};
      if (newHeat < retireThreshold) {
        fields.stage = 'retired';
        fields.heat = newHeat;
      } else {
        if (t.stage === 'emerging' && simNow - t.createdAt >= riseH * 3_600_000) fields.stage = 'peak';
        if (t.heat - newHeat >= MIN_HEAT_DELTA) fields.heat = newHeat;
      }
      if (fields.heat === undefined && fields.stage === undefined) continue;
      try {
        await this.api.adminUpdateTopic(this.adminToken, t.id, fields);
        touched++;
        if (fields.stage === 'retired') logger.info(`🍂 话题「${t.title}」热度耗尽（${newHeat.toFixed(3)} < ${retireThreshold}），自动退潮`);
        else if (fields.stage === 'peak') logger.info(`🔥 话题「${t.title}」进入顶峰期`);
      } catch (err) {
        logger.warn(`话题生命周期：写回「${t.title}」失败：${String(err)}`);
      }
    }
    this.store.setWorldKv(KV_LAST_DECAY, String(simNow));
    return touched;
  }
}
