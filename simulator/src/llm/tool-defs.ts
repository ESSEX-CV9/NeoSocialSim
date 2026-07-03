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
  description: '按关键词搜图素材，返回编号候选（编号 n 供后续选定/关联时指认）。没搜到可换关键词再搜。',
  input_schema: {
    type: 'object',
    properties: { query: { type: 'string' }, source: { type: 'string', description: '图源（选填）' } },
    required: ['query'],
  },
};

/** RP 媒体工具（设计 m5-context-assembly §6.1：一套实现两档共用，注入与否由驱动模式/注入闸定）。 */
export const readLineMedia: ToolDefinition = {
  name: 'read_line_media',
  description:
    '看你生活线上挂着的素材（你自己的照片——同一件事的帖子该用同一组素材，别每次配不相干的图）。返回编号候选。',
  input_schema: { type: 'object', properties: {} },
};

export const attachMedia: ToolDefinition = {
  name: 'attach_media',
  description:
    '把选好的素材定为本帖附件（用 search_media / read_line_media 返回的编号 n）。发帖时附件随帖带出；某个失败会告诉你，可换素材或直接纯文本发。',
  input_schema: {
    type: 'object',
    properties: { ns: { type: 'array', items: { type: 'number' }, description: '候选编号列表（按想要的顺序）' } },
    required: ['ns'],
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

/** 定向检索工具共用的日期参数描述（模拟世界日期，执行器转模拟时间 ms）。 */
const SINCE_DESC = '只要这个日期之后发的（格式 2026-04-01 或 2026-04-01 14:30）';
const UNTIL_DESC = '只要这个日期之前发的（格式同上）';

export const searchPosts: ToolDefinition = {
  name: 'search_posts',
  description: '按关键词搜帖，可选限定作者和时间范围（翻几个月前的旧帖用 sinceDate/untilDate 圈定时段）。',
  input_schema: {
    type: 'object',
    properties: {
      query: { type: 'string' },
      author: { type: 'string', description: '只搜这个账号发的帖（handle，即 @ 后面的账号名）' },
      sinceDate: { type: 'string', description: SINCE_DESC },
      untilDate: { type: 'string', description: UNTIL_DESC },
      limit: { type: 'number' },
    },
    required: ['query'],
  },
};

export const getUserPosts: ToolDefinition = {
  name: 'get_user_posts',
  description: '取某用户最近的帖子（handle 即 @ 后面的账号名），可选限定时间范围。',
  input_schema: {
    type: 'object',
    properties: {
      handle: { type: 'string' },
      sinceDate: { type: 'string', description: SINCE_DESC },
      untilDate: { type: 'string', description: UNTIL_DESC },
      limit: { type: 'number' },
    },
    required: ['handle'],
  },
};

export const searchUserInteractions: ToolDefinition = {
  name: 'search_user_interactions',
  description:
    '查两个账号之间的历史互动（互相的回复与引用，最新在前）——回复某人前翻旧往来用。可选按关键词与时间范围收窄。',
  input_schema: {
    type: 'object',
    properties: {
      handle: { type: 'string', description: '一方的账号名' },
      otherHandle: { type: 'string', description: '另一方的账号名' },
      query: { type: 'string', description: '关键词（选填）' },
      sinceDate: { type: 'string', description: SINCE_DESC },
      untilDate: { type: 'string', description: UNTIL_DESC },
      limit: { type: 'number' },
    },
    required: ['handle', 'otherHandle'],
  },
};

/** CA 专用（store 背书，不在 LIVE_TOOL_DEFS——执行器由 ca.ts 组合注入）。 */
export const searchArchivedLifelines: ToolDefinition = {
  name: 'search_archived_lifelines',
  description:
    '按关键词搜 ta 自己已完结归档的生活线（过去做完的事的全记录），命中返回条目全文。想不起来的旧事先来这里翻。关键词留空则列全部归档。',
  input_schema: { type: 'object', properties: { query: { type: 'string', description: '关键词（可空）' } } },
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
  searchUserInteractions,
  createPostReply,
  likePost,
  repost,
  followUser,
  searchMedia,
];
