import type { Entity, System, TickContext } from '../ecs/types.js';
import type { ApiClient } from '../api-client.js';
import type { TuningService } from '../tuning/tuning-service.js';
import type { NpcStateStore } from '../state/npc-state-store.js';
import type { AuraTier } from '@socialsim/shared';
import type { WorldRuntime } from './sm/world-runtime.js';
import { TopicRegistry, matchTopicByText } from './sm/topic-registry.js';
import { scheduleCascadeForPost } from './sm/cascade.js';
import { readAuraConfig } from './aura-config.js';
import { enqueuePromotion } from './aura-promotion.js';
import { req } from './sm/util.js';
import { logger } from '../logger.js';

/** 一档光环的策略：注意力档 + 排几条氛围反应。 */
interface TierPolicy {
  tier: 'high' | 'mid' | 'low';
  reactionCount: [number, number];
}

/**
 * 真人帖观察器（设计 design.md「拟真性防护·光环旋钮 / 现实冷漠基线」+ 真人帖升格 #10）：
 * 引擎本来看不见真人玩家自己发的顶层帖（送信员只捕捉冲着 NPC 来的互动）。本 System 按真实时间节流，
 * 轮询真人玩家册（aura.json）里每个真人的近期顶层帖，只处理没见过的新帖，做两件事：
 *  - **#9 光环**：按该真人的档位给这条帖排若干氛围反应（既有推送级联，见 sm/cascade）。猜得到话题就排
 *    话题相关反应、猜不到就排通用反应；现实档=现实冷漠基线(0–2)、温和/主角逐级放大。
 *  - **#10 升格**：过一道机械前置闸（粉丝/真实互动/冷却/话题容量）才把这条帖塞进升格队列，
 *    交自动导演（须 gm.enabled 开）过目——升不升由剧情 agent 裁量，且是罕见事件。
 * 盲评：档位与放大全在引擎层，绝不进任何提示词；被驱动号（NPC）在册也跳过（它们发帖走既有级联）。
 * 每真人一个帖 id 水位线（world_kv，帖 id 单调）；首次扫描只立水位不补历史。
 */
export class AuraWatcher implements System {
  readonly name = 'AuraWatcher';
  private lastCheckRealMs = 0;

  constructor(
    private api: ApiClient,
    private tuning: TuningService,
    private store: NpcStateStore,
    private entityMap: Map<string, Entity>,
    private runtime: WorldRuntime,
    private topics: TopicRegistry,
    private worldLanguage: string,
    private nowReal: () => number = () => Date.now(),
  ) {}

  async update(_entities: Entity[], tick: TickContext): Promise<void> {
    const interval = req<number>(this.tuning, 'aura.checkIntervalRealMs');
    const now = this.nowReal();
    if (now - this.lastCheckRealMs < interval) return;
    this.lastCheckRealMs = now;
    await this.scan(tick.simTime, tick.tickNumber);
  }

  /** 一轮观察（冒烟直调）。返回本轮排了级联的真人帖数（观察/断言用）。 */
  async scan(simNow: number, tickNumber: number): Promise<number> {
    const worldId = this.tuning.worldId;
    if (!worldId) return 0;
    const cfg = readAuraConfig(this.tuning.root, worldId);
    const handles = Object.keys(cfg.entries);
    if (!handles.length) return 0;

    const tierPolicy = req<Record<AuraTier, TierPolicy>>(this.tuning, 'aura.tierPolicy');
    // 被驱动号（NPC）的顶层帖走既有级联，不在这里重复排（handle 归一化小写对齐 aura.json）。
    const driven = new Set([...this.entityMap.values()].map((e) => e.profile.handle.toLowerCase()));

    let touched = 0;
    for (const handle of handles) {
      if (driven.has(handle)) continue;
      const policy = tierPolicy[cfg.entries[handle]!];
      if (!policy) continue;
      touched += await this.scanHandle(handle, policy, simNow, tickNumber);
    }
    return touched;
  }

  private async scanHandle(handle: string, policy: TierPolicy, simNow: number, tickNumber: number): Promise<number> {
    const scanLimit = req<number>(this.tuning, 'aura.scanLimitPerHandle');
    let items: Array<Record<string, any>>;
    try {
      const res = await this.api.getUserPosts(handle, undefined, scanLimit);
      items = (res.items ?? []) as Array<Record<string, any>>;
    } catch (err) {
      logger.warn(`光环观察器拉帖失败 @${handle}（本轮跳过）：${String(err)}`);
      return 0; // 取数失败不动水位，下轮重试
    }
    if (!items.length) return 0;

    const wmKey = `aura.wm.${handle}`;
    const ids = items.map((it) => Number(it.id)).filter((n) => Number.isFinite(n));
    const maxId = ids.length ? Math.max(...ids) : 0;
    const wmRaw = this.store.getWorldKv(wmKey);
    if (wmRaw === null) {
      this.store.setWorldKv(wmKey, String(maxId)); // 首扫只立水位，不补历史（开新世界不补远古帖）
      return 0;
    }
    const watermark = Number(wmRaw);
    const fresh = items.filter((it) => Number(it.id) > watermark);

    let touched = 0;
    let profile: { followers: number; name?: string } | null = null; // 懒取（只在升格候选时拉一次）
    for (const it of fresh) {
      try {
        const postId = String(it.id);
        const text = String(it.content ?? '');
        // #9 光环反应
        if (this.scheduleHalo(postId, text, policy, simNow, tickNumber)) touched++;
        // #10 升格前置闸（cheap 检查先行：真实互动够了才拉粉丝数）
        const interactions = num(it.likeCount) + num(it.replyCount) + num(it.repostCount) + num(it.quoteCount);
        if (this.promotePreCheck(interactions, simNow)) {
          if (!profile) profile = await this.fetchProfile(handle);
          if (profile.followers >= req<number>(this.tuning, 'aura.promote.minFollowers')) {
            enqueuePromotion(this.store, {
              postId,
              authorHandle: handle,
              ...(profile.name ? { authorName: profile.name } : {}),
              text,
              followers: profile.followers,
              interactions,
            });
            this.store.setWorldKv('aura.lastPromoteAtSim', String(simNow));
            logger.info(`✨ 真人帖入升格队列 @${handle}（帖 ${postId}，粉丝 ${profile.followers}、互动 ${interactions}）`);
          }
        }
      } catch (err) {
        logger.warn(`光环观察器处理帖失败 @${handle}（跳过该帖）：${String(err)}`);
      }
    }
    this.store.setWorldKv(wmKey, String(maxId)); // best-effort 推进：坏帖跳过不重排，避免重复排级联
    return touched;
  }

  /** #9：按档位排级联反应。猜得到话题排话题反应、否则排通用反应。返回是否真排了（数量>0）。 */
  private scheduleHalo(postId: string, text: string, policy: TierPolicy, simNow: number, tickNumber: number): boolean {
    const rng = this.runtime.rngFor(`aura:${postId}`, tickNumber);
    const topicName = matchTopicByText(this.topics, text); // 真人无阵营/兴趣身份：纯按文本关键词分类
    const n = scheduleCascadeForPost({
      store: this.store,
      tuning: this.tuning,
      rng,
      simNow,
      tier: policy.tier,
      rootPostId: postId,
      countRange: policy.reactionCount,
      firstDelay: req<{ min: number; max: number }>(this.tuning, 'aura.firstDelaySimMin'),
      gap: req<{ min: number; max: number }>(this.tuning, 'aura.delaySimMin'),
      ...(topicName ? { topic: topicName } : { generic: true }),
      ...(this.worldLanguage ? { language: this.worldLanguage } : {}),
    });
    return n > 0;
  }

  /** #10 前置闸（不含粉丝数——那要额外 API 调用，放最后）：真实互动达标 + 距上次升格过了冷却 + 活跃话题没超容量。 */
  private promotePreCheck(interactions: number, simNow: number): boolean {
    if (interactions < req<number>(this.tuning, 'aura.promote.minInteractions')) return false;
    const cooldownMs = req<number>(this.tuning, 'aura.promote.cooldownSimHours') * 3_600_000;
    const last = Number(this.store.getWorldKv('aura.lastPromoteAtSim') ?? NaN);
    if (Number.isFinite(last) && simNow - last < cooldownMs) return false;
    const activeTopics = this.topics.all().length;
    if (activeTopics >= req<number>(this.tuning, 'aura.promote.maxActiveTopics')) return false;
    return true;
  }

  private async fetchProfile(handle: string): Promise<{ followers: number; name?: string }> {
    try {
      const r = (await this.api.getUserByHandle(handle)) as { user?: { followerCount?: number; displayName?: string } };
      return { followers: num(r?.user?.followerCount), ...(r?.user?.displayName ? { name: r.user.displayName } : {}) };
    } catch {
      return { followers: 0 };
    }
  }
}

function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}
