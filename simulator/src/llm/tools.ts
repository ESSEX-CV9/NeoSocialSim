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
          const data = await api.searchPosts(input.query as string, ctx.token, (input.limit as number) ?? defaultLimit);
          const posts = data.items.map((p: any) => ({ id: p.id, author: p.author?.handle, content: p.content }));
          return JSON.stringify(posts);
        }
        case 'get_user_posts': {
          const data = await api.getUserPosts(input.handle as string, ctx.token, (input.limit as number) ?? defaultLimit);
          const posts = data.items.map((p: any) => ({ id: p.id, content: p.content, likes: p.likeCount }));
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
  'search_posts', 'get_user_posts', 'search_media',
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
