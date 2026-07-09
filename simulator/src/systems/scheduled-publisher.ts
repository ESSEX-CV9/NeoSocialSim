import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { ScheduledPost } from '@socialsim/shared';
import type { Entity, System, TickContext } from '../ecs/types.js';
import type { ApiClient } from '../api-client.js';
import type { TuningService } from '../tuning/tuning-service.js';
import type { TraceSink } from '../trace/trace-sink.js';
import type { NpcStateStore } from '../state/npc-state-store.js';
import { logger } from '../logger.js';

/**
 * 排程帖发布器（时间轴「排未来」，设计 m5-editor-design.md §4）：把作者排在"当前模拟时间之后"的
 * 待发帖到点用 admin 代理发帖放出——发布端的又一个内容来源，与库存 / 模板并列。
 *
 * - 待发帖存世界文件 data/worlds/<id>/scheduled-posts.json（编辑器直写、世界自包含），本器每 tick 现读
 *   （存盘即热生效，没起模拟器也能先排、起来即照发）。
 * - 已发防重的账本由本器独占（npc-state.db scheduled_published 表），不回写世界文件——两者不争同一文件。
 * - createdAt=作者排定的 atSim（到点即准点发出，不是"发现时的现在"），保时间轴上位置精准。
 * - 发布者 = authorHandle 解析成 userId（handle 便于世界文件可移植）；解析不到 = 该账号不存在，作废该条
 *   （记进账本防每 tick 重试）。
 */
export class ScheduledPublisher implements System {
  readonly name = 'ScheduledPublisher';

  constructor(
    private api: ApiClient,
    private adminToken: string,
    private dataDir: string,
    private tuning: TuningService,
    private store: NpcStateStore,
    private trace: TraceSink,
  ) {}

  private filePath(worldId: string): string {
    return path.join(this.dataDir, 'worlds', worldId, 'scheduled-posts.json');
  }

  /** 现读世界排程帖文件；无文件 / 坏文件返回空。 */
  private load(worldId: string): ScheduledPost[] {
    const file = this.filePath(worldId);
    if (!existsSync(file)) return [];
    try {
      const doc = JSON.parse(readFileSync(file, 'utf-8').replace(/^﻿/, '')) as { posts?: ScheduledPost[] } | null;
      return (doc?.posts ?? []).filter(
        (p) => p && typeof p.id === 'string' && typeof p.authorHandle === 'string' && typeof p.content === 'string' && typeof p.atSim === 'number',
      );
    } catch (err) {
      logger.warn(`读取 scheduled-posts.json 失败 ${file}: ${String(err)}`);
      return [];
    }
  }

  async update(_entities: Entity[], tick: TickContext): Promise<void> {
    const worldId = this.tuning.worldId;
    if (!worldId) return;
    const posts = this.load(worldId);
    if (!posts.length) return;

    const published = this.store.publishedScheduledIds();
    const due = posts.filter((p) => !published.has(p.id) && p.atSim <= tick.simTime).sort((a, b) => a.atSim - b.atSim);
    if (!due.length) return;

    for (const p of due) {
      let authorId: string;
      try {
        const res = (await this.api.getUserByHandle(p.authorHandle)) as { user?: { id?: number } };
        const id = res?.user?.id;
        if (id === undefined || id === null) {
          // 账号不存在：作废该条（记账本防每 tick 重试），发布 id 记 '-'（表示未落成真帖）。
          this.store.markScheduledPublished(p.id, '-', tick.simTime);
          logger.warn(`排程帖 ${p.id} 作废：账号 @${p.authorHandle} 不存在`);
          continue;
        }
        authorId = String(id);
      } catch (err) {
        logger.warn(`排程帖 ${p.id} 解析 @${p.authorHandle} 失败（下个 tick 重试）: ${String(err)}`);
        continue; // 社交站暂不可达：不作废，下个周期再试
      }

      try {
        const { id: postId } = await this.api.adminCreatePost(this.adminToken, {
          authorId,
          content: p.content,
          createdAt: p.atSim, // 准点发出：createdAt 用排定时刻而非现在
          ...(p.replyToId !== undefined ? { replyToId: String(p.replyToId) } : {}),
          ...(p.quoteOfId !== undefined ? { quoteOfId: String(p.quoteOfId) } : {}),
        });
        this.store.markScheduledPublished(p.id, postId, tick.simTime);
        this.trace.emit({
          at: Date.now(),
          simTime: tick.simTime,
          entity: p.authorHandle,
          action: p.replyToId !== undefined ? 'reply' : p.quoteOfId !== undefined ? 'quote' : 'post',
          shape: p.replyToId !== undefined ? 'reply' : p.quoteOfId !== undefined ? 'quote' : 'standalone',
          intent: 'scheduled',
          postId,
          ...(p.replyToId !== undefined ? { targetPostId: String(p.replyToId) } : {}),
          ...(p.quoteOfId !== undefined ? { targetPostId: String(p.quoteOfId) } : {}),
        });
        logger.info(`排程帖 ${p.id} 已发出为帖 ${postId}（@${p.authorHandle}）`);
      } catch (err) {
        logger.warn(`排程帖 ${p.id} 发布失败（下个 tick 重试）: ${String(err)}`);
        // 不记账本：留待下个周期重试（如父帖尚未存在 / 社交站瞬时错误）
      }
    }
  }
}
