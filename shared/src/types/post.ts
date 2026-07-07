/** 帖子实体（贫血模型：纯数据，无行为） */
export interface Post {
  id: number;
  authorId: number;
  content: string;
  /** 若为回复，指向被回复的帖子 */
  replyToId: number | null;
  /** 若为引用转发，指向被引用的帖子 */
  quoteOfId: number | null;
  /** 模拟时间（unix 毫秒形式） */
  createdAt: number;
  likeCount: number;
  repostCount: number;
  /** 被引用次数（前端与转发数合并显示） */
  quoteCount: number;
  replyCount: number;
  /** replyCount 里注水的部分：真实回复数 = replyCount − injectedReplyCount（回复图标按真实数点亮） */
  injectedReplyCount: number;
  /** 浏览量：曝光计数（卡片进入视口由客户端批量上报；模拟器层可经同一 API 或管理端注入） */
  viewCount: number;
  /** 软删除：保留占位以维持对话串完整（"此帖已删除"） */
  deleted: boolean;
  /** 折叠回复（"被折叠的更多回复"实体帖）：不进常规回复列表与通知，详情页真实回复取尽后按页放出 */
  folded: boolean;
}
