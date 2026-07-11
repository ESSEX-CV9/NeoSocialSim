import type { CreateScheduledPostRequest, ScheduledPostView, UpdateScheduledPostRequest } from '@socialsim/shared';
import { ConflictError, NotFoundError, ValidationError } from '../../core/errors/app-error.js';
import type { WorldManager } from '../../core/world/world-manager.js';
import type { MediaService } from '../media/media.service.js';
import type { PostsService } from './posts.service.js';
import { parseMediaIds, scheduledPostsRepo, type ScheduledPostRow } from './scheduled-posts.repo.js';

const MAX_CONTENT_LENGTH = 280; // 与 posts.service 一致

function toView(row: ScheduledPostRow): ScheduledPostView {
  return {
    id: row.id,
    content: row.content,
    scheduledAt: row.scheduled_at,
    replyToId: row.reply_to_id,
    quoteOfId: row.quote_of_id,
    mediaIds: parseMediaIds(row.media_ids),
    status: row.status,
    publishedPostId: row.published_post_id,
    createdAt: row.created_at,
  };
}

/**
 * 定时发布服务（网站正经功能）：写好一条帖锁定内容，到设定的世界时间由 `runDue` 周期任务
 * 走 `PostsService.create` 正常发出——发帖的一切后续（媒体/通知/@提及/计数）都归它，本服务不重复。
 * 真人在前端用、虚拟用户走同一 `POST /api/posts/scheduled`。
 */
export class ScheduledPostsService {
  private publishing = false;

  constructor(
    private readonly worldManager: WorldManager,
    private readonly postsService: PostsService,
    private readonly mediaService: MediaService,
  ) {}

  /** 建一条定时帖。轻校验（内容/时间/媒体可挂）供前端即时反馈；发出时 PostsService 再做全量校验。 */
  create(authorId: number, input: CreateScheduledPostRequest): ScheduledPostView {
    const content = (input.content ?? '').trim();
    const mediaIds = input.mediaIds ?? [];
    if (content.length === 0 && mediaIds.length === 0) throw new ValidationError('内容不能为空');
    if (content.length > MAX_CONTENT_LENGTH) throw new ValidationError(`内容最长 ${MAX_CONTENT_LENGTH} 字符`);
    if (input.replyToId !== undefined && input.quoteOfId !== undefined) {
      throw new ValidationError('一条帖子不能同时是回复和引用');
    }
    const { db, clock } = this.worldManager.current();
    if (!Number.isFinite(input.scheduledAt) || input.scheduledAt <= clock.now()) {
      throw new ValidationError('定时时间必须晚于当前世界时间（要立刻发请用普通发帖）');
    }
    this.mediaService.validateAttachable(authorId, mediaIds);
    const id = scheduledPostsRepo.insert(db, {
      authorId,
      content,
      replyToId: input.replyToId ?? null,
      quoteOfId: input.quoteOfId ?? null,
      mediaIds,
      scheduledAt: input.scheduledAt,
      createdAt: clock.now(),
    });
    return toView(scheduledPostsRepo.findById(db, id)!);
  }

  /** 我的定时帖（缺省列全部；status 可筛）。 */
  listMine(authorId: number, status?: ScheduledPostRow['status']): ScheduledPostView[] {
    const { db } = this.worldManager.current();
    return scheduledPostsRepo.listByAuthor(db, authorId, status).map(toView);
  }

  /** 改一条待发帖（仅本人、仅 pending）。 */
  update(authorId: number, id: number, patch: UpdateScheduledPostRequest): ScheduledPostView {
    const { db, clock } = this.worldManager.current();
    const row = this.ownedPending(db, authorId, id);
    if (patch.content !== undefined) {
      const c = patch.content.trim();
      const media = patch.mediaIds ?? parseMediaIds(row.media_ids);
      if (c.length === 0 && media.length === 0) throw new ValidationError('内容不能为空');
      if (c.length > MAX_CONTENT_LENGTH) throw new ValidationError(`内容最长 ${MAX_CONTENT_LENGTH} 字符`);
    }
    if (patch.scheduledAt !== undefined && (!Number.isFinite(patch.scheduledAt) || patch.scheduledAt <= clock.now())) {
      throw new ValidationError('定时时间必须晚于当前世界时间');
    }
    if (patch.mediaIds !== undefined) this.mediaService.validateAttachable(authorId, patch.mediaIds);
    scheduledPostsRepo.update(db, id, {
      ...(patch.content !== undefined ? { content: patch.content.trim() } : {}),
      ...(patch.scheduledAt !== undefined ? { scheduledAt: patch.scheduledAt } : {}),
      ...(patch.mediaIds !== undefined ? { mediaIds: patch.mediaIds } : {}),
    });
    return toView(scheduledPostsRepo.findById(db, id)!);
  }

  /** 取消一条待发帖（仅本人、仅 pending）：删除，不留痕。 */
  cancel(authorId: number, id: number): void {
    const { db } = this.worldManager.current();
    this.ownedPending(db, authorId, id);
    scheduledPostsRepo.delete(db, id);
  }

  private ownedPending(db: ReturnType<WorldManager['current']>['db'], authorId: number, id: number): ScheduledPostRow {
    const row = scheduledPostsRepo.findById(db, id);
    if (!row || row.author_id !== authorId) throw new NotFoundError(`定时帖 #${id} 不存在`);
    if (row.status !== 'pending') throw new ConflictError('这条已经发出或已取消，不能再改');
    return row;
  }

  /**
   * 周期任务：把当前世界里到点的待发帖发出去（走 PostsService.create，享正常发帖全流程）。
   * 只作用于活动世界（跟随世界时钟：暂停就等、快进就到点即发）；不依赖模拟器。
   * 永久性错误（校验/权限/目标帖不存在）标 failed 不再重试；瞬时错误留 pending 下轮再试。
   */
  async runDue(): Promise<void> {
    if (this.publishing) return; // 上一轮还在发，跳过防重入（单线程 + 异步）
    let ctx: ReturnType<WorldManager['current']>;
    try {
      ctx = this.worldManager.current();
    } catch {
      return; // 没有活动世界
    }
    const worldId = ctx.worldId;
    const due = scheduledPostsRepo.listDue(ctx.db, ctx.clock.now());
    if (!due.length) return;

    this.publishing = true;
    try {
      for (const row of due) {
        if (this.worldManager.activeWorldId() !== worldId) break; // 世界切走了，停手
        try {
          const post = await this.postsService.create(row.author_id, {
            content: row.content,
            ...(row.reply_to_id !== null ? { replyToId: row.reply_to_id } : {}),
            ...(row.quote_of_id !== null ? { quoteOfId: row.quote_of_id } : {}),
            mediaIds: parseMediaIds(row.media_ids),
          });
          scheduledPostsRepo.markPublished(ctx.db, row.id, post.id);
        } catch (err) {
          if (err instanceof ValidationError || err instanceof NotFoundError || err instanceof ConflictError) {
            // 永久性：内容/媒体不合法、回复/引用的目标帖已删——标失败不再重试（失败行经 API 可见）
            scheduledPostsRepo.markFailed(ctx.db, row.id);
          }
          // 其余（瞬时错误）：留 pending，下轮再试
        }
      }
    } finally {
      this.publishing = false;
    }
  }
}
