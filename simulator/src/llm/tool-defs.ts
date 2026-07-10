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
  description: 'Browse the latest posts site-wide, newest first — a quick feel for what people are talking about.',
  input_schema: { type: 'object', properties: { limit: { type: 'number', description: 'how many (default 12)' } } },
};

/**
 * 公开资料查询（盲评原则，m5-real-usage-contract）：走公开 API、只回站上任何人可见的公开面。
 * 前身 read_npc_profile 直读管理端 npc-profiles 全档（drivingMode 等引擎字段 + 真人查无档案的反向判定），
 * 泄露「谁是 NPC」，2026-07-08 撤换。
 */
export const readUserProfile: ToolDefinition = {
  name: 'read_user_profile',
  description:
    "Look up a user's public profile by handle (the name after @): display name, bio, verification, follower and post counts — exactly what anyone on the site can see.",
  input_schema: { type: 'object', properties: { handle: { type: 'string' } }, required: ['handle'] },
};

export const likePost: ToolDefinition = {
  name: 'like_post',
  description: '给某条帖点赞。',
  input_schema: { type: 'object', properties: { postId: { type: 'string' } }, required: ['postId'] },
};

export const searchMedia: ToolDefinition = {
  name: 'search_media',
  description:
    'Search image material by keyword; returns numbered candidates (refer to a candidate by its number n when selecting or linking later). No hits? Try different keywords — or go without an image.',
  input_schema: {
    type: 'object',
    properties: { query: { type: 'string' }, source: { type: 'string', description: 'image source (optional)' } },
    required: ['query'],
  },
};

export const searchVideo: ToolDefinition = {
  name: 'search_video',
  description:
    'Search for videos by keyword across the video sites; returns numbered candidates with title/duration/site. Pick with attach_media by number, same as images — ingest happens on attach: embeddable sites (YouTube, bilibili…) become a link card appended to your post text automatically, other sites download into the library first (may take a while). If this tool reports unavailable or ingest fails, post without video.',
  input_schema: {
    type: 'object',
    properties: { query: { type: 'string' }, source: { type: 'string', description: 'video site (optional)' } },
    required: ['query'],
  },
};

/** RP 媒体工具（设计 m5-context-assembly §6.1：一套实现两档共用，注入与否由驱动模式/注入闸定）。 */
export const readLineMedia: ToolDefinition = {
  name: 'read_line_media',
  description:
    'List the photos already linked to your life threads — your own pictures. The same event keeps the same set of photos across posts, so check here before searching anew. Returns numbered candidates.',
  input_schema: { type: 'object', properties: {} },
};

export const attachMedia: ToolDefinition = {
  name: 'attach_media',
  description:
    'Attach chosen material to this post by candidate number(s) from search_media / read_line_media. Call it BEFORE submitting — with no attach_media call the post has no image. If attaching fails you will be told; switch material or post text-only.',
  input_schema: {
    type: 'object',
    properties: { ns: { type: 'array', items: { type: 'number' }, description: 'candidate numbers, in display order' } },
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
  description: 'List the topics currently trending in this world.',
  input_schema: { type: 'object', properties: {} },
};

export const readLore: ToolDefinition = {
  name: 'read_lore',
  description:
    'Read one world-lore document in full by filename. Always read the full text before citing anything an index mentioned — summaries lose the usable detail.',
  input_schema: { type: 'object', properties: { filename: { type: 'string', description: '.md filename' } }, required: ['filename'] },
};

export const listLore: ToolDefinition = {
  name: 'list_lore',
  description: 'List all world-lore documents with one-line summaries.',
  input_schema: { type: 'object', properties: {} },
};

/** 定向检索工具共用的日期参数描述（模拟世界日期，执行器转模拟时间 ms）。 */
const SINCE_DESC = 'only posts after this in-world date (e.g. "2026-04-01" or "2026-04-01 14:30")';
const UNTIL_DESC = 'only posts before this in-world date (same format)';

export const searchPosts: ToolDefinition = {
  name: 'search_posts',
  description:
    'Search past posts by keyword, optionally filtered by author (handle) and in-world date range. Unfiltered searches surface only recent matches — set sinceDate/untilDate whenever the task points at a period months back.',
  input_schema: {
    type: 'object',
    properties: {
      query: { type: 'string' },
      author: { type: 'string', description: 'only posts by this account (handle — the name after @)' },
      sinceDate: { type: 'string', description: SINCE_DESC },
      untilDate: { type: 'string', description: UNTIL_DESC },
      limit: { type: 'number' },
    },
    required: ['query'],
  },
};

export const getUserPosts: ToolDefinition = {
  name: 'get_user_posts',
  description:
    "Fetch a user's recent posts by handle (the name after @), optionally within a date range — their public track record.",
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
    'Fetch the interaction history between two accounts — replies and quotes in both directions, newest first. Check this before briefing any reply: old acquaintances must not read like strangers. Optional keyword and date filters.',
  input_schema: {
    type: 'object',
    properties: {
      handle: { type: 'string', description: 'one account (handle)' },
      otherHandle: { type: 'string', description: 'the other account (handle)' },
      query: { type: 'string', description: 'keyword (optional)' },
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
    "Search the character's own archived life records — full accounts of finished past affairs. The first place to look for something she would half-remember. Empty query lists all archives.",
  input_schema: { type: 'object', properties: { query: { type: 'string', description: 'keyword (may be empty)' } } },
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
  readUserProfile,
  createPostScene,
  replyToPost,
  likePost,
  searchMedia,
];

/** 活世界后端工具集（HTTP API；M5-5 驱动）。 */
export const LIVE_TOOL_DEFS: ToolDefinition[] = [
  browseTimeline,
  getTrendingTopics,
  readUserProfile,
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
