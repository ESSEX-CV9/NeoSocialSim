import type { Page, UpdateProfileRequest, UserProfile, UserSummary, VerifiedType } from '@socialsim/shared';
import { NotFoundError, ValidationError } from '../../core/errors/app-error.js';
import { decodeCursor, encodeCursor } from '../../core/pagination.js';
import type { WorldManager } from '../../core/world/world-manager.js';
import type { MediaService } from '../media/media.service.js';
import { toUser, usersRepo, type UserRow } from './users.repo.js';

const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 50;

export class UsersService {
  constructor(
    private readonly worldManager: WorldManager,
    private readonly mediaService: MediaService,
  ) {}

  /** media id → 公开文件 URL（null 透传） */
  avatarUrlOf(mediaId: number | null): string | null {
    return mediaId !== null ? this.mediaService.fileUrl(mediaId) : null;
  }

  /** 推荐关注列表（粉丝最多的人，排除自己与已关注） */
  suggested(viewerId: number | null, limit = 5): (UserSummary & { followerCount: number })[] {
    const { db } = this.worldManager.current();
    return usersRepo.suggested(db, viewerId, limit).map((r) => ({
      id: r.id,
      handle: r.handle,
      displayName: r.display_name,
      avatarUrl: this.avatarUrlOf(r.avatar_media_id),
      verified: r.verified as VerifiedType,
      followerCount: r.follower_count,
    }));
  }

  /** 全部账号（游标分页，id 升序）；供时间轴列全部轨道（含从未发帖者）。不含 isBot。 */
  listAll(cursor?: string, limit?: number): Page<UserSummary> {
    const { db } = this.worldManager.current();
    const pageSize = Math.max(1, Math.min(MAX_PAGE_SIZE, limit ?? DEFAULT_PAGE_SIZE));
    const parts = decodeCursor(cursor);
    const afterId = parts && typeof parts[0] === 'number' ? parts[0] : null;
    const rows = usersRepo.listAll(db, afterId, pageSize + 1);
    const hasMore = rows.length > pageSize;
    const pageRows = hasMore ? rows.slice(0, pageSize) : rows;
    const last = pageRows[pageRows.length - 1];
    const items: UserSummary[] = pageRows.map((r) => ({
      id: r.id,
      handle: r.handle,
      displayName: r.display_name,
      avatarUrl: this.avatarUrlOf(r.avatar_media_id),
      verified: r.verified as VerifiedType,
    }));
    return { items, nextCursor: hasMore && last ? encodeCursor([last.id]) : null };
  }

  /** 按 handle 找用户 id；不存在返回 null（@mention 解析等场景，不抛错） */
  findIdByHandle(handle: string): number | null {
    const { db } = this.worldManager.current();
    return usersRepo.findByHandle(db, handle)?.id ?? null;
  }

  getProfileByHandle(handle: string, viewerId: number | null = null): UserProfile {
    const { db } = this.worldManager.current();
    const row = usersRepo.findByHandle(db, handle);
    if (!row) throw new NotFoundError(`用户 @${handle} 不存在`);
    return this.buildProfile(row, viewerId);
  }

  getProfileById(id: number, viewerId: number | null = null): UserProfile {
    const { db } = this.worldManager.current();
    const row = usersRepo.findById(db, id);
    if (!row) throw new NotFoundError(`用户 #${id} 不存在`);
    return this.buildProfile(row, viewerId);
  }

  updateMe(userId: number, patch: UpdateProfileRequest): UserProfile {
    if (patch.displayName !== undefined && patch.displayName.trim().length === 0) {
      throw new ValidationError('昵称不能为空');
    }
    if (patch.avatarMediaId !== undefined && patch.avatarMediaId !== null) {
      this.mediaService.validateOwnedImage(userId, patch.avatarMediaId);
    }
    if (patch.bannerMediaId !== undefined && patch.bannerMediaId !== null) {
      this.mediaService.validateOwnedImage(userId, patch.bannerMediaId);
    }
    // 个人链接：空串/null 清除；无协议前缀自动补 https://
    let website: string | null | undefined;
    if (patch.website !== undefined) {
      const raw = patch.website?.trim() ?? '';
      if (raw.length === 0) website = null;
      else if (/^https?:\/\//i.test(raw)) website = raw;
      else website = `https://${raw}`;
      if (website !== null && website.length > 200) {
        throw new ValidationError('链接过长（最多 200 字符）');
      }
    }
    if (
      patch.birthDate !== undefined &&
      patch.birthDate !== null &&
      patch.birthDate.length > 0 &&
      !/^\d{4}-\d{2}-\d{2}$/.test(patch.birthDate)
    ) {
      throw new ValidationError('出生日期格式须为 YYYY-MM-DD');
    }
    const { db, clock } = this.worldManager.current();
    // 认证时间：取消认证清空；已认证态下作者可手动指定（回溯资历）；状态变化未指定则取世界时钟现值
    let verifiedAt: number | null | undefined;
    if (patch.verified !== undefined || patch.verifiedAt !== undefined) {
      const row = usersRepo.findById(db, userId);
      const nextVerified = patch.verified ?? (row?.verified as VerifiedType | undefined) ?? 'none';
      if (nextVerified === 'none') {
        if (row && row.verified !== 'none') verifiedAt = null;
      } else if (patch.verifiedAt !== undefined) {
        verifiedAt = patch.verifiedAt;
      } else if (row && row.verified !== nextVerified) {
        verifiedAt = clock.now();
      }
    }
    const emptyToNull = (v: string | null | undefined) => {
      const s = v?.trim() ?? '';
      return s.length === 0 ? null : s;
    };
    usersRepo.updateProfile(db, userId, {
      ...(patch.displayName !== undefined ? { displayName: patch.displayName.trim() } : {}),
      ...(patch.bio !== undefined ? { bio: patch.bio } : {}),
      ...(patch.avatarMediaId !== undefined ? { avatarMediaId: patch.avatarMediaId } : {}),
      ...(patch.bannerMediaId !== undefined ? { bannerMediaId: patch.bannerMediaId } : {}),
      ...(patch.verified !== undefined ? { verified: patch.verified } : {}),
      ...(verifiedAt !== undefined ? { verifiedAt } : {}),
      ...(website !== undefined ? { website } : {}),
      ...(patch.location !== undefined ? { location: emptyToNull(patch.location) } : {}),
      ...(patch.birthDate !== undefined ? { birthDate: emptyToNull(patch.birthDate) } : {}),
      ...(patch.profession !== undefined ? { profession: emptyToNull(patch.profession) } : {}),
      ...(patch.injectedFollowerCount !== undefined ? { injectedFollowerCount: patch.injectedFollowerCount } : {}),
    });
    return this.getProfileById(userId);
  }

  /** 置顶帖写入（校验在 posts.service 完成；新置顶天然替换旧值） */
  setPinnedPost(userId: number, postId: number): void {
    const { db } = this.worldManager.current();
    usersRepo.setPinnedPostId(db, userId, postId);
  }

  /** 取消置顶/删除帖子时清除；仅当当前置顶正是该帖时生效 */
  clearPinnedPost(userId: number, postId: number): void {
    const { db } = this.worldManager.current();
    usersRepo.clearPinnedIfMatches(db, userId, postId);
  }

  private buildProfile(row: UserRow, viewerId: number | null = null): UserProfile {
    const { db } = this.worldManager.current();
    // 共同关注者：仅登录观察者看他人主页时计算
    const known =
      viewerId !== null && viewerId !== row.id
        ? usersRepo.knownFollowers(db, row.id, viewerId, 3)
        : { rows: [], total: 0 };
    return {
      ...toUser(row),
      ...usersRepo.counts(db, row.id),
      followedByViewer:
        viewerId !== null && viewerId !== row.id && usersRepo.isFollowedBy(db, row.id, viewerId),
      blockedByViewer:
        viewerId !== null && viewerId !== row.id && usersRepo.isBlocking(db, viewerId, row.id),
      pinnedPostId: row.pinned_post_id,
      avatarUrl: this.avatarUrlOf(row.avatar_media_id),
      bannerUrl: this.avatarUrlOf(row.banner_media_id),
      avatarMediaId: row.avatar_media_id,
      bannerMediaId: row.banner_media_id,
      verified: row.verified as VerifiedType,
      verifiedAt: row.verified_at,
      website: row.website,
      location: row.location,
      birthDate: row.birth_date,
      profession: row.profession,
      knownFollowers: known.rows.map((r) => ({
        id: r.id,
        handle: r.handle,
        displayName: r.display_name,
        avatarUrl: this.avatarUrlOf(r.avatar_media_id),
        verified: r.verified as VerifiedType,
      })),
      knownFollowerCount: known.total,
    };
  }
}
