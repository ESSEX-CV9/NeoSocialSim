import type { LlmImage, ToolDefinition } from './types.js';
import { formatWorldDateTimeCompact, gregorianYearOf, isCustomCalendar } from '@socialsim/shared';
import { LIVE_TOOL_DEFS } from './tool-defs.js';
import { shapeSearchResults } from './media-tools.js';
import { worldCalendar } from '../prompt/world-calendar.js';
import type { ApiClient } from '../api-client.js';

/**
 * 工具执行结果：纯文本，或 文本+附图（直接看图 §6.4 第 4 层——媒体工具结果携带候选缩略图，
 * agent-runtime 装进 tool_result 的 images，三协议 provider 各按其形态转换）。
 */
export type ToolResult = string | { content: string; images?: LlmImage[] };

/** 取工具结果的文本部分（审计日志与包装执行器用）。 */
export function toolResultText(r: ToolResult): string {
  return typeof r === 'string' ? r : r.content;
}

export interface ToolExecutor {
  definitions: ToolDefinition[];
  execute(name: string, input: Record<string, unknown>, context: ToolContext): Promise<ToolResult>;
}

export interface ToolContext {
  token: string;
  adminToken: string;
  userId: string;
  handle: string;
}

/** 工具执行的可调项（微型截断禁令：帖子正文不截；列表默认条数从 tuning context.* / media.* 传入）。 */
export interface ToolExecutorOptions {
  /** browse_timeline / search 类列表工具的默认条数（LLM 传 limit 可覆盖）。 */
  timelineLimit?: number;
  /** search_media 整形后返回的候选条数上限（tuning media.searchLimit）。 */
  mediaLimit?: number;
  /** search_media 的分级参数（tuning media.searchRating，作者的设置非审查闸）。 */
  mediaRating?: string;
  /** 每条候选透传的源侧标签条数上限（tuning media.tagsPerCandidate）。 */
  mediaTagLimit?: number;
}

/**
 * 工具入参的模拟世界日期字符串 → 模拟时间 ms。格式 `YYYY-MM-DD` 或 `YYYY-MM-DD HH:mm`。
 * 手动按**本地时区**拆解（与提示词里 fmtSimTime 的口径一致）——不能用 Date.parse：
 * 纯日期串它按 UTC 解析，会跟提示词显示的时刻差出一个时区。无法解析返回 undefined（工具容错跳过该过滤）。
 * 自定义历法世界（换皮式）：LLM 在上下文里看到的是「纪元名+世界年份」（fmtSimDateTime 产出），
 * 回填的日期按同一口径解读——剥可选的纪元名前缀、世界年份换回公历年再拆。
 */
export function parseSimDate(input: unknown): number | undefined {
  if (typeof input !== 'string') return undefined;
  let s = input.trim();
  const cal = worldCalendar();
  if (cal?.eraName && s.startsWith(cal.eraName)) s = s.slice(cal.eraName.length).trim();
  const m = s.match(/^(\d{1,4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2}))?$/);
  if (!m) return undefined;
  const year = isCustomCalendar(cal) ? gregorianYearOf(Number(m[1]), cal) : Number(m[1]);
  const ts = new Date(
    year, Number(m[2]) - 1, Number(m[3]),
    m[4] !== undefined ? Number(m[4]) : 0, m[5] !== undefined ? Number(m[5]) : 0,
  ).getTime();
  return Number.isFinite(ts) ? ts : undefined;
}

/** 帖子时间给 LLM 看的形态（含年份——长尾检索翻的就是几个月前）；自定义历法世界为「纪元名+世界年份」。 */
export function fmtSimDateTime(ms: number): string {
  return formatWorldDateTimeCompact(ms, worldCalendar());
}

/**
 * 活世界后端工具执行器：工具定义取自协议层 `tool-defs.ts`（LIVE_TOOL_DEFS），execute 经 HTTP API 操作真社交站。
 * 当前未被驱动（M5-5 GM 导演层接入），是「活后端 = 数据出口」的就绪接缝。
 */
export function createToolExecutor(api: ApiClient, options?: ToolExecutorOptions): ToolExecutor {
  const defs = LIVE_TOOL_DEFS;
  const defaultLimit = options?.timelineLimit ?? 30;

  /** 人名统一 昵称 (@handle)（小修②）：工具结果里只有裸 handle 时 LLM 会拿裸 id 称呼人。 */
  function nameOf(author: { handle?: string; displayName?: string } | undefined): string | undefined {
    if (!author?.handle) return undefined;
    return author.displayName ? `${author.displayName} (@${author.handle})` : `@${author.handle}`;
  }

  async function execute(name: string, input: Record<string, unknown>, ctx: ToolContext): Promise<string> {
    try {
      switch (name) {
        case 'browse_timeline': {
          const data = await api.getTimeline(ctx.token, (input.limit as number) ?? defaultLimit);
          const posts = data.items.map((item: any) => {
            const p = item.post ?? item;
            return { id: p.id, author: nameOf(p.author), content: p.content, likes: p.likeCount, reposts: p.repostCount };
          });
          return JSON.stringify(posts);
        }
        case 'get_trending_topics': {
          // stage 是引擎生命周期词汇，不喂模型（盲评原则）；heat 是平台可见概念，保留。
          const data = await api.getActiveTopics(ctx.adminToken);
          return JSON.stringify(data.topics.map((t: any) => ({ id: t.id, title: t.title, heat: t.heat, tags: t.tags })));
        }
        case 'read_user_profile': {
          // 盲评原则（m5-real-usage-contract）：走公开 API + 白名单字段——真人与 NPC 查出来形态一致，
          // 绝不带引擎档案（drivingMode 等），也不存在「查无档案=真人」的反向判定。
          const data = (await api.getUserByHandle(String(input.handle ?? ''), ctx.token)) as { user?: Record<string, unknown> };
          const u = data.user ?? (data as Record<string, unknown>);
          return JSON.stringify({
            handle: u.handle, displayName: u.displayName, bio: u.bio ?? null,
            verified: u.verified ?? 'none', followerCount: u.followerCount,
            followingCount: u.followingCount, postCount: u.postCount,
            location: u.location ?? null, website: u.website ?? null,
          });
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
          const posts = data.items.map((p: any) => ({ id: p.id, author: nameOf(p.author), at: fmtSimDateTime(p.createdAt), content: p.content }));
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
            author: nameOf(p.author),
            at: fmtSimDateTime(p.createdAt),
            content: p.content,
            ...(p.inReplyTo ? { inReplyTo: { author: nameOf(p.inReplyTo.author), content: p.inReplyTo.content } } : {}),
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
          // 整形编号候选（CA 备料的图候选是参考素材：编号+描述即可，原始 URL 不进上下文）
          const { results } = await api.searchMedia(ctx.token, input.query as string, {
            ...(input.source ? { source: input.source as string } : {}),
            ...(options?.mediaRating ? { rating: options.mediaRating } : {}),
          });
          if (!results.length) return JSON.stringify({ results: [], note: '没搜到，可换关键词或换图源再试' });
          return JSON.stringify(shapeSearchResults(results, options?.mediaLimit ?? 12, options?.mediaTagLimit ?? 10));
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
  'browse_timeline', 'get_trending_topics', 'read_user_profile', 'read_lore', 'list_lore',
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
