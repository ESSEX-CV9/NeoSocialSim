/**
 * Agent 工具定义（协议层，单一来源）。各后端（沙盒内存 / 活世界 HTTP API）import 这里的定义、只各自实现 execute。
 *
 * 「一套引擎、可换后端」里，工具定义是共享的协议；数据出口（execute 连谁）才是后端差异。
 * **约定**：某工具在当前后端未实现时，execute 返回 `{ note: '...' }`（而非报错），让 LLM 优雅降级、不撞 `Unknown tool`。
 *
 * 现状（M5-5 前）：沙盒后端（agent-tools.ts，活）与活后端（tools.ts，未驱动）的工具集尚未完全对齐——
 * 个别工具契约不同（如发帖：沙盒 create_post 用 scene + 另有 reply_to_post；活后端 create_post 用 replyToId）。
 * 本模块如实并列托管二者，**不在此强行统一**；待 GM 导演层（M5-5）真正驱动活后端时再定 canonical 集。
 */
import type { ToolDefinition } from './types.js';

// ── 共享核心（两后端同名同契约；描述用中文，贴合中文世界与已测沙盒路径）──

export const browseTimeline: ToolDefinition = {
  name: 'browse_timeline',
  description: '浏览最近的全站帖子（最新在前），看看大家在聊什么。',
  input_schema: { type: 'object', properties: { limit: { type: 'number', description: '取多少条，默认 12' } } },
};

export const readNpcProfile: ToolDefinition = {
  name: 'read_npc_profile',
  description: '按 userId 看另一个用户是谁（昵称、关注圈子、立场）。',
  input_schema: { type: 'object', properties: { userId: { type: 'number' } }, required: ['userId'] },
};

export const likePost: ToolDefinition = {
  name: 'like_post',
  description: '给某条帖点赞。',
  input_schema: { type: 'object', properties: { postId: { type: 'string' } }, required: ['postId'] },
};

export const searchMedia: ToolDefinition = {
  name: 'search_media',
  description: '按关键词搜图，返回可配到帖子的候选。',
  input_schema: {
    type: 'object',
    properties: { query: { type: 'string' }, source: { type: 'string', description: '图源（选填）' } },
    required: ['query'],
  },
};

// ── 发帖：两后端契约不同，并列托管，M5-5 再统一 ──

/** 沙盒发顶层帖：scene 选填（聊的圈子）。沙盒回复另走 replyToPost。 */
export const createPostScene: ToolDefinition = {
  name: 'create_post',
  description: '以你的身份发一条顶层帖。scene 选填，是这条帖聊的圈子（如你关注的某个领域）。',
  input_schema: {
    type: 'object',
    properties: { content: { type: 'string', description: '帖子正文' }, scene: { type: 'string', description: '聊的圈子（选填）' } },
    required: ['content'],
  },
};

/** 活世界发帖：replyToId 选填（填则为回复）。 */
export const createPostReply: ToolDefinition = {
  name: 'create_post',
  description: '发一条帖（这是你向社交网络发布内容的方式）。replyToId 选填，填了即回复该帖。',
  input_schema: {
    type: 'object',
    properties: {
      content: { type: 'string', description: '帖子正文（≤280 字）' },
      replyToId: { type: 'string', description: '回复时填被回复帖 id' },
    },
    required: ['content'],
  },
};

// ── 沙盒后端独有 ──

export const readSelf: ToolDefinition = {
  name: 'read_self',
  description: '（备用）回顾你自己的身份/人设/当前心情/最近发过的帖。你的身份通常已在系统提示词里给出，一般无需调用此工具。',
  input_schema: { type: 'object', properties: {} },
};

export const getThread: ToolDefinition = {
  name: 'get_thread',
  description: '看某条帖所在讨论串下的全部帖子（按串根 id）。',
  input_schema: { type: 'object', properties: { rootId: { type: 'string' } }, required: ['rootId'] },
};

export const replyToPost: ToolDefinition = {
  name: 'reply_to_post',
  description: '回复某条帖（postId 取自 browse_timeline / get_thread）。',
  input_schema: { type: 'object', properties: { postId: { type: 'string' }, content: { type: 'string' } }, required: ['postId', 'content'] },
};

// ── 活后端独有（未驱动，M5-5 接 ApiClient）──

export const getTrendingTopics: ToolDefinition = {
  name: 'get_trending_topics',
  description: '取当前世界活跃话题列表。',
  input_schema: { type: 'object', properties: {} },
};

export const readLore: ToolDefinition = {
  name: 'read_lore',
  description: '按文件名读一篇世界观设定文档。',
  input_schema: { type: 'object', properties: { filename: { type: 'string', description: '.md 文件名' } }, required: ['filename'] },
};

export const listLore: ToolDefinition = {
  name: 'list_lore',
  description: '列全部设定文档与其摘要。',
  input_schema: { type: 'object', properties: {} },
};

export const searchPosts: ToolDefinition = {
  name: 'search_posts',
  description: '按关键词搜帖。',
  input_schema: { type: 'object', properties: { query: { type: 'string' }, limit: { type: 'number' } }, required: ['query'] },
};

export const getUserPosts: ToolDefinition = {
  name: 'get_user_posts',
  description: '取某用户最近的帖子（handle 即 @ 后面的账号名）。',
  input_schema: { type: 'object', properties: { handle: { type: 'string' }, limit: { type: 'number' } }, required: ['handle'] },
};

export const repost: ToolDefinition = {
  name: 'repost',
  description: '转发某条帖。',
  input_schema: { type: 'object', properties: { postId: { type: 'string' } }, required: ['postId'] },
};

export const followUser: ToolDefinition = {
  name: 'follow_user',
  description: '关注某用户。',
  input_schema: { type: 'object', properties: { userId: { type: 'string' } }, required: ['userId'] },
};

/** 沙盒后端工具集（内存快照 + 累积 actions）。 */
export const SANDBOX_TOOL_DEFS: ToolDefinition[] = [
  readSelf,
  browseTimeline,
  getThread,
  readNpcProfile,
  createPostScene,
  replyToPost,
  likePost,
  searchMedia,
];

/** 活世界后端工具集（HTTP API；M5-5 驱动）。 */
export const LIVE_TOOL_DEFS: ToolDefinition[] = [
  browseTimeline,
  getTrendingTopics,
  readNpcProfile,
  readLore,
  listLore,
  searchPosts,
  getUserPosts,
  createPostReply,
  likePost,
  repost,
  followUser,
  searchMedia,
];
