import type { UserProfile, VerifiedType } from './user.js';

export interface RegisterRequest {
  handle: string;
  displayName: string;
  password: string;
}

export interface LoginRequest {
  handle: string;
  password: string;
}

export interface AuthResponse {
  token: string;
  user: UserProfile;
}

export interface UpdateProfileRequest {
  displayName?: string;
  bio?: string;
  /** 须为本人所有的图片媒体；null = 恢复默认（哈希色块/纯色） */
  avatarMediaId?: number | null;
  bannerMediaId?: number | null;
  /** 认证标识（模拟器内自助设定） */
  verified?: VerifiedType;
  /**
   * 认证时间（模拟时间毫秒），仅当结果认证状态非 none 时生效：
   * 给了就用它（新设认证或单独改已有认证的时间均可）；省略 = 状态变化时取世界时钟现值。
   */
  verifiedAt?: number;
  /** 个人链接；空串或 null = 清除。无协议前缀时服务端补 https:// */
  website?: string | null;
  /** 位置（自由文本）；空串或 null = 清除 */
  location?: string | null;
  /** 出生日期（YYYY-MM-DD）；null = 清除 */
  birthDate?: string | null;
  /** 专业类别 key；null = 清除 */
  profession?: string | null;
  /** 自定义粉丝数（合成注入，≥0）：显示粉丝数 = 真实关注数 + 此值。本地单机给玩家塑造世界形象。 */
  injectedFollowerCount?: number;
}

export interface CreatePostRequest {
  content: string;
  replyToId?: number;
  quoteOfId?: number;
  /** 附加媒体 id（≤4，须本人所有且未挂过其他帖）；有媒体时 content 可为空 */
  mediaIds?: number[];
}

/**
 * 定时发布（网站正经功能，仿 X 的「定时发布」）：写好一条帖锁定内容，到设定的**世界时间**
 * 自动发出。真人在前端用、虚拟用户走同一 API（`POST /api/posts/scheduled`）。
 * 到点由服务端周期任务按世界时钟发出，不依赖模拟器在跑。
 * 与编辑器/导演的「排未来帖」（types/scheduled.ts，世界文件、模拟器发布）是两码事。
 */
export interface CreateScheduledPostRequest {
  content: string;
  /** 到点发出的世界模拟时间（unix 毫秒）；须晚于当前世界时间。 */
  scheduledAt: number;
  replyToId?: number;
  quoteOfId?: number;
  mediaIds?: number[];
}

/** 改一条待发的定时帖（只能改还没发出去的；字段给了才改）。 */
export interface UpdateScheduledPostRequest {
  content?: string;
  scheduledAt?: number;
  mediaIds?: number[];
}

/** 一条定时帖（待发/已发）的视图。 */
export interface ScheduledPostView {
  id: number;
  content: string;
  scheduledAt: number;
  replyToId: number | null;
  quoteOfId: number | null;
  mediaIds: number[];
  status: 'pending' | 'published' | 'failed';
  /** 已发时指向真正发出的帖 id。 */
  publishedPostId: number | null;
  createdAt: number;
}
