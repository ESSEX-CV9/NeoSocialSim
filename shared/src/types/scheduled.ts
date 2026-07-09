/**
 * 排程帖（时间轴「排未来」）：作者在时间轴上放到"当前模拟时间之后"的一条待发帖，
 * 到点由模拟器发布器用同一个 admin 代理发帖接口放出——发布端的又一个内容来源
 * （与库存、模板并列，见 docs/llm-layer/m5-editor-design.md §4）。
 *
 * 存储 = 世界文件 data/worlds/<id>/scheduled-posts.json（作者/编辑器直写、世界自包含）；
 * 已发防重的账本由模拟器独占（npc-state.db scheduled_published 表），两者不争同一文件。
 *
 * "填过去"（建历史帖）不进此表——它经 admin 代理发帖以回溯 createdAt 直接落库、即时可见。
 */
export interface ScheduledPost {
  /** 稳定 id（编辑器生成，作者不手填）；模拟器据它记"这条发过了"。 */
  id: string;
  /** 由谁发（@handle，不含 @）；发布时解析成 userId。用 handle 而非 id 便于世界文件可移植。 */
  authorHandle: string;
  /** 正文。 */
  content: string;
  /** 到点发布的世界模拟时间（unix 毫秒）。 */
  atSim: number;
  /** 可选：回复某条已存在的帖（其 id）。 */
  replyToId?: number;
  /** 可选：引用某条已存在的帖（其 id）。 */
  quoteOfId?: number;
}

export interface ScheduledPostsFile {
  posts: ScheduledPost[];
}
