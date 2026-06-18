import type { System, Entity, TickContext } from '../ecs/types.js';
import type { ApiClient } from '../api-client.js';
import type { TraceSink } from '../trace/trace-sink.js';
import type { TuningService } from '../tuning/tuning-service.js';
import { idStr } from '../ids.js';
import { logger } from '../logger.js';

/**
 * 互动系统（确定性，被动/内容驱动，见 docs/m5-npc-model.md）。NPC 在线时刷时间线，对刷到的每条帖
 * 算"相关度"，再按"反应倾向 × 相关度"决定点赞 / 转发——不挂时钟空掷。
 *
 * 相关度取最强信号：命中兴趣 / 同圈子 / 大事件全网热度 / 底噪（什么都不命中也有极小值，世界非绝对茧房）。
 * 立场距离门控（趋同 vs 开怼）、关系 / 情绪加权属状态机层，本阶段先只做"命中相关就按倾向反应"这半截；
 * 大事件全网热度需话题 / 事件系统落地后才有值，在那之前该项恒为 0。回复由 CascadeSystem 接管。
 */
export class InteractionSystem implements System {
  name = 'InteractionSystem';

  constructor(
    private api: ApiClient,
    private trace: TraceSink,
    /** 用于按作者查其驱动账号、判同圈子（faction 相关度）。 */
    private entityMap: Map<string, Entity>,
    private tuning: TuningService,
  ) {}

  async update(entities: Entity[], ctx: TickContext): Promise<void> {
    const hour = new Date(ctx.simTime).getHours();
    const browseProb = this.tuning.get<number>('reaction.browseProbPerTick') ?? 0.3;
    for (const entity of entities) {
      if (!entity.auth) continue;
      if ((entity.schedule.activeHours[hour] ?? 0) <= 0) continue; // 离线不刷
      if (Math.random() > browseProb) continue; // 不是每 tick 都刷
      await this.browseAndInteract(entity, ctx);
    }
  }

  private async browseAndInteract(entity: Entity, ctx: TickContext): Promise<void> {
    try {
      const timeline = await this.api.getTimeline(entity.auth!.token, 10);
      if (!timeline.items.length) return;

      for (const item of timeline.items) {
        const post = item.post ?? item;
        if (!post.author) continue;
        if (String(post.author.id) === entity.profile.userId) continue;
        if (post.likedByViewer) continue;

        const relevance = this.relevance(entity, post);
        if (relevance <= 0) continue;

        const pid = idStr(post.id);

        if (Math.random() < entity.behavior.reactLike * relevance) {
          await this.api.likePost(entity.auth!.token, pid);
          logger.info(`[${entity.profile.handle}] liked post ${pid} by @${post.author.handle}`);
          this.trace.emit({
            at: Date.now(), simTime: ctx.simTime, entity: entity.profile.handle,
            action: 'like', shape: null, targetPostId: pid,
          });
        }

        if (Math.random() < entity.behavior.reactRepost * relevance) {
          await this.api.repost(entity.auth!.token, pid);
          logger.info(`[${entity.profile.handle}] reposted post ${pid} by @${post.author.handle}`);
          this.trace.emit({
            at: Date.now(), simTime: ctx.simTime, entity: entity.profile.handle,
            action: 'repost', shape: null, targetPostId: pid,
          });
          break;
        }
      }
    } catch (err) {
      logger.error(`[${entity.profile.handle}] interaction failed:`, err);
    }
  }

  /** 相关度 = 取最强信号：命中兴趣 / 同圈子 / 底噪（大事件热度待话题系统，暂为 0）。 */
  private relevance(entity: Entity, post: { content?: string; author?: { id?: unknown } }): number {
    const w = this.tuning.get<Record<string, number>>('reaction.relevanceWeights') ?? {};
    let rel = w.baseline ?? 0;
    const text = typeof post.content === 'string' ? post.content : '';
    if (entity.profile.interests.some((i) => i && text.includes(i))) {
      rel = Math.max(rel, w.interest ?? 0);
    }
    const author = post.author?.id !== undefined ? this.entityMap.get(String(post.author.id)) : undefined;
    if (author && author.profile.factions.some((f) => entity.profile.factions.includes(f))) {
      rel = Math.max(rel, w.faction ?? 0);
    }
    return rel;
  }
}
