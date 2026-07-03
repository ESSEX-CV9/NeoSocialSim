import type { ToolDefinition } from './types.js';
import { LIVE_TOOL_DEFS } from './tool-defs.js';
import type { ApiClient } from '../api-client.js';

export interface ToolExecutor {
  definitions: ToolDefinition[];
  execute(name: string, input: Record<string, unknown>, context: ToolContext): Promise<string>;
}

export interface ToolContext {
  token: string;
  adminToken: string;
  userId: string;
  handle: string;
}

/** 工具执行的可调项（微型截断禁令：帖子正文不截；列表默认条数从 tuning context.* 传入）。 */
export interface ToolExecutorOptions {
  /** browse_timeline / search 类列表工具的默认条数（LLM 传 limit 可覆盖）。 */
  timelineLimit?: number;
}

/**
 * 工具入参的模拟世界日期字符串 → 模拟时间 ms。格式 `YYYY-MM-DD` 或 `YYYY-MM-DD HH:mm`。
 * 手动按**本地时区**拆解（与提示词里 fmtSimTime 的口径一致）——不能用 Date.parse：
 * 纯日期串它按 UTC 解析，会跟提示词显示的时刻差出一个时区。无法解析返回 undefined（工具容错跳过该过滤）。
 */
export function parseSimDate(input: unknown): number | undefined {
  if (typeof input !== 'string') return undefined;
  const m = input.trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2}))?$/);
  if (!m) return undefined;
  const ts = new Date(
    Number(m[1]), Number(m[2]) - 1, Number(m[3]),
    m[4] !== undefined ? Number(m[4]) : 0, m[5] !== undefined ? Number(m[5]) : 0,
  ).getTime();
  return Number.isFinite(ts) ? ts : undefined;
}

/** 帖子时间给 LLM 看的形态（含年份——长尾检索翻的就是几个月前）。 */
export function fmtSimDateTime(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * 活世界后端工具执行器：工具定义取自协议层 `tool-defs.ts`（LIVE_TOOL_DEFS），execute 经 HTTP API 操作真社交站。
 * 当前未被驱动（M5-5 GM 导演层接入），是「活后端 = 数据出口」的就绪接缝。
 */
export function createToolExecutor(api: ApiClient, options?: ToolExecutorOptions): ToolExecutor {
  const defs = LIVE_TOOL_DEFS;
  const defaultLimit = options?.timelineLimit ?? 30;

  async function execute(name: string, input: Record<string, unknown>, ctx: ToolContext): Promise<string> {
    try {
      switch (name) {
        case 'browse_timeline': {
          const data = await api.getTimeline(ctx.token, (input.limit as number) ?? defaultLimit);
          const posts = data.items.map((item: any) => {
            const p = item.post ?? item;
            return { id: p.id, author: p.author?.handle, content: p.content, likes: p.likeCount, reposts: p.repostCount };
          });
          return JSON.stringify(posts);
        }
        case 'get_trending_topics': {
          const data = await api.getActiveTopics(ctx.adminToken);
          return JSON.stringify(data.topics.map((t: any) => ({ id: t.id, title: t.title, heat: t.heat, stage: t.stage, tags: t.tags })));
        }
        case 'read_npc_profile': {
          const data = await api.get(`/api/admin/npc-profiles/${input.userId}`, ctx.adminToken);
          return JSON.stringify(data);
        }
        case 'read_lore': {
          const data = await api.get(`/api/admin/lore/${encodeURIComponent(input.filename as string)}`, ctx.adminToken);
          return (data as any).content;
        }
        case 'list_lore': {
          const data = await api.get('/api/admin/lore', ctx.adminToken);
          return JSON.stringify((data as any).files);
        }
        case 'search_posts': {
          const data = await api.searchPosts(input.query as string, ctx.token, (input.limit as number) ?? defaultLimit, {
            ...(input.author ? { author: input.author as string } : {}),
            ...(parseSimDate(input.sinceDate) !== undefined ? { from: parseSimDate(input.sinceDate)! } : {}),
            ...(parseSimDate(input.untilDate) !== undefined ? { to: parseSimDate(input.untilDate)! } : {}),
          });
          const posts = data.items.map((p: any) => ({ id: p.id, author: p.author?.handle, at: fmtSimDateTime(p.createdAt), content: p.content }));
          return JSON.stringify(posts);
        }
        case 'get_user_posts': {
          const data = await api.getUserPosts(input.handle as string, ctx.token, (input.limit as number) ?? defaultLimit, {
            ...(parseSimDate(input.sinceDate) !== undefined ? { from: parseSimDate(input.sinceDate)! } : {}),
            ...(parseSimDate(input.untilDate) !== undefined ? { to: parseSimDate(input.untilDate)! } : {}),
          });
          const posts = data.items.map((p: any) => ({ id: p.id, at: fmtSimDateTime(p.createdAt), content: p.content, likes: p.likeCount }));
          return JSON.stringify(posts);
        }
        case 'search_user_interactions': {
          const data = await api.getUserInteractions(
            input.handle as string,
            input.otherHandle as string,
            ctx.token,
            (input.limit as number) ?? defaultLimit,
            {
              ...(input.query ? { q: input.query as string } : {}),
              ...(parseSimDate(input.sinceDate) !== undefined ? { from: parseSimDate(input.sinceDate)! } : {}),
              ...(parseSimDate(input.untilDate) !== undefined ? { to: parseSimDate(input.untilDate)! } : {}),
            },
          );
          const posts = data.items.map((p: any) => ({
            id: p.id,
            author: p.author?.handle,
            at: fmtSimDateTime(p.createdAt),
            content: p.content,
            ...(p.inReplyTo ? { inReplyTo: { author: p.inReplyTo.author?.handle, content: p.inReplyTo.content } } : {}),
          }));
          return JSON.stringify(posts);
        }
        case 'create_post': {
          const result = await api.createPost(ctx.token, input.content as string, input.replyToId as string | undefined);
          return JSON.stringify({ success: true, postId: result.id });
        }
        case 'like_post': {
          await api.likePost(ctx.token, input.postId as string);
          return JSON.stringify({ success: true });
        }
        case 'repost': {
          await api.repost(ctx.token, input.postId as string);
          return JSON.stringify({ success: true });
        }
        case 'follow_user': {
          await api.follow(ctx.token, input.userId as string);
          return JSON.stringify({ success: true });
        }
        case 'search_media': {
          const params = new URLSearchParams({ q: input.query as string });
          if (input.source) params.set('source', input.source as string);
          const data = await api.get(`/api/media-search?${params}`, ctx.token);
          return JSON.stringify(data);
        }
        default:
          return JSON.stringify({ error: `Unknown tool: ${name}` });
      }
    } catch (err: any) {
      return JSON.stringify({ error: err.message ?? String(err) });
    }
  }

  return { definitions: defs, execute };
}

/** CA 备料只读工具集名单（绝不含发帖/点赞/转发/关注等写动作）。 */
const READ_ONLY_TOOLS = new Set([
  'browse_timeline', 'get_trending_topics', 'read_npc_profile', 'read_lore', 'list_lore',
  'search_posts', 'get_user_posts', 'search_user_interactions', 'search_media',
]);

/**
 * 只读工具执行器（供 CA 备料 agent）：复用上面的执行实现，但只暴露读类工具定义——
 * CA 只找资料、不动世界（生成与发布解耦，写动作由发布端/RP 之外的流程负责）。
 */
export function createReadToolExecutor(api: ApiClient, options?: ToolExecutorOptions): ToolExecutor {
  const full = createToolExecutor(api, options);
  return {
    definitions: full.definitions.filter((d) => READ_ONLY_TOOLS.has(d.name)),
    execute: full.execute,
  };
}
