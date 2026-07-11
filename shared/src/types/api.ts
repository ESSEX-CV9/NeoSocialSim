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
