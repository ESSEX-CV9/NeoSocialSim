import type { LifeLineEntry, StatusEvent } from '@socialsim/shared';
import type { ApiClient } from '../api-client.js';
import type { Entity } from '../ecs/types.js';
import type { TuningService } from '../tuning/tuning-service.js';
import type { WorldPost } from '../systems/sm/world-view.js';
import { formatWorldMonthDay } from '@socialsim/shared';
import { req } from '../systems/sm/util.js';
import { worldCalendar } from './world-calendar.js';

/**
 * RP/CA 上下文的「近期窗口」装配（设计 docs/llm-layer/m5-context-assembly.md §3.1 必给块）：
 * 自我时间线（她最近发过什么）+ 串上文（回复时整条链）从真站异步取好，交给提示词组装器同步拼块。
 * 近身事件不在此取——它已随内态持久在 entity.recentEvents，组装器直接读。
 *
 * 取数失败一律容错为空（发帖不因窗口取数失败而中断）；窗口大小与安全阀全部取自 tuning `context.*`。
 */

/** 自我时间线一条（她自己发过的帖）。 */
export interface SelfPost {
  /** 帖子 id（渲染为 [post N]，供 RP 回合工具指认——如引用自己的旧帖）。 */
  id: string;
  text: string;
  simTime: number;
  likeCount: number;
  replyCount: number;
  /** 是回复别人（true）还是顶层帖。 */
  isReply: boolean;
}

/** 串上文一层（根帖→…→被回复帖路径上的一条，或她自己在串里的发言）。 */
export interface ThreadEntry {
  /** 帖子 id（渲染为 [post N]，供 submit_reply/submit_quote/like_post 指认）。 */
  id: string;
  authorHandle?: string;
  authorName?: string;
  text: string;
  isSelf: boolean;
  simTime: number;
}

/** 首页时间线一条（她打开手机刷到的：关注流优先、全局补足）。 */
export interface FeedEntry {
  /** 原帖 id（转发条目也用底下原帖的 id——她赞/回的是原帖）。 */
  id: string;
  authorHandle?: string;
  authorName?: string;
  text: string;
  simTime: number;
  likeCount: number;
  replyCount: number;
  /** 转发条目：谁转的（渲染「某某转发了 …」）。 */
  repostedBy?: string;
}

/** 装配好的近期窗口（喂 buildPersonaPrompt 的 live 参数与 CA 的必给简报）。 */
export interface PromptLiveContext {
  /** 当前模拟时间（当下语境块用）。 */
  nowSim: number;
  /** 她最近发的帖（窗口内，旧→新）。 */
  selfPosts: SelfPost[];
  /** 她首页刷到的（关注流优先 + 全局补足，新→旧）。写手块消费；CA 不消费（它有 browse_timeline 工具）。 */
  feed?: FeedEntry[];
  /** 回复/引用时：根帖→…→被回复帖的完整路径。 */
  threadPath?: ThreadEntry[];
  /** 她自己在该串里说过、但不在路径上的发言（旧→新）。 */
  selfInThread?: ThreadEntry[];
  /** 进行中的生活线（含私密——RP 块内部按门控过滤；CA 拿全量）。调用方从 store 取后填入。 */
  lifeLines?: LifeLineEntry[];
}

/** 装配器对世界读数的依赖（实时路径给 WorldView 的方法；预览路径给 API 兜底实现）。 */
export interface LiveContextDeps {
  api: ApiClient;
  /** 取单帖（实时路径复用 WorldView 缓存）。 */
  postById: (id: string) => Promise<WorldPost | undefined>;
  /** 取某串（rootId）的回复（用于「自己在串里说过的话」）。 */
  threadReplies: (rootId: string, limit: number) => Promise<WorldPost[]>;
}

/** 组装一个角色的近期窗口。parent = 回复/引用时的被回复帖（触发串上文取数）。 */
export async function assembleLiveContext(
  deps: LiveContextDeps,
  entity: Entity,
  tuning: TuningService,
  nowSim: number,
  parent?: WorldPost,
): Promise<PromptLiveContext> {
  const windowPosts = req<number>(tuning, 'context.recentWindow.posts');
  const windowMs = req<number>(tuning, 'context.recentWindow.simHours') * 3_600_000;
  const ctx: PromptLiveContext = { nowSim, selfPosts: [] };

  // 自我时间线：最近 N 条或最近 M 模拟小时，先到者为准（窗口定义，见设计 §3.1）。
  try {
    const res = await deps.api.getUserPosts(entity.profile.handle, entity.auth?.token, windowPosts);
    const items = (res.items ?? []) as Array<{ id?: number | string; content?: string; createdAt?: number; likeCount?: number; replyCount?: number; replyToId?: unknown }>;
    ctx.selfPosts = items
      .filter((p) => typeof p.createdAt === 'number' && nowSim - p.createdAt <= windowMs)
      .map((p) => ({
        id: String(p.id ?? ''),
        text: p.content ?? '',
        simTime: p.createdAt ?? 0,
        likeCount: p.likeCount ?? 0,
        replyCount: p.replyCount ?? 0,
        isReply: p.replyToId != null,
      }))
      .sort((a, b) => a.simTime - b.simTime);
  } catch {
    ctx.selfPosts = [];
  }

  // 首页时间线（feed，设计 m5-player-presence.md §1.1）：她的关注流优先（自己 token 拉 home，
  // latest 排序含关注对象的转发条目）+ 全局流补足；剔自己的帖、按原帖 id 去重。
  // 取数失败一律容错（发帖不因 feed 挂掉中断）——两路都失败 feed 缺省不渲染块。
  const feedLimit = req<number>(tuning, 'context.feed.posts');
  if (feedLimit > 0) {
    const feed: FeedEntry[] = [];
    const seenIds = new Set<string>();
    const collect = (items: unknown[]): void => {
      for (const it of items) {
        if (feed.length >= feedLimit) return;
        const wrap = it as { type?: string; post?: unknown; repostedBy?: { handle?: string; displayName?: string } };
        const pv = (wrap.post ?? it) as {
          id?: number | string;
          author?: { id?: number | string; handle?: string; displayName?: string };
          content?: string; createdAt?: number; likeCount?: number; replyCount?: number;
        };
        if (pv?.id === undefined || pv.id === null) continue;
        const id = String(pv.id);
        if (seenIds.has(id) || String(pv.author?.id ?? '') === entity.profile.userId) continue;
        seenIds.add(id);
        const reposter = wrap.type === 'repost' && wrap.repostedBy?.handle
          ? (wrap.repostedBy.displayName ? `${wrap.repostedBy.displayName} (@${wrap.repostedBy.handle})` : `@${wrap.repostedBy.handle}`)
          : undefined;
        feed.push({
          id,
          text: pv.content ?? '',
          simTime: pv.createdAt ?? 0,
          likeCount: pv.likeCount ?? 0,
          replyCount: pv.replyCount ?? 0,
          ...(pv.author?.handle ? { authorHandle: pv.author.handle } : {}),
          ...(pv.author?.displayName ? { authorName: pv.author.displayName } : {}),
          ...(reposter ? { repostedBy: reposter } : {}),
        });
      }
    };
    if (entity.auth?.token) {
      try {
        collect(((await deps.api.getTimeline(entity.auth.token, feedLimit, 'home')).items ?? []) as unknown[]);
      } catch { /* 关注流拉不到：全靠全局补 */ }
    }
    if (feed.length < feedLimit) {
      try {
        collect(((await deps.api.getTimeline(undefined, feedLimit, 'global')).items ?? []) as unknown[]);
      } catch { /* 全局也失败：feed 保持已收的（可能为空） */ }
    }
    if (feed.length) ctx.feed = feed;
  }

  // 串上文：沿「回复了谁」一路向上到根帖（安全阀 context.thread.maxDepth），再补她自己在串里的其他发言。
  if (parent) {
    const maxDepth = req<number>(tuning, 'context.thread.maxDepth');
    const path: ThreadEntry[] = [];
    const pathIds = new Set<string>();
    let cur: WorldPost | undefined = parent;
    for (let depth = 0; cur && depth < maxDepth; depth++) {
      path.unshift(toEntry(cur, entity));
      pathIds.add(cur.id);
      if (!cur.replyToId) break;
      try {
        cur = await deps.postById(cur.replyToId);
      } catch {
        cur = undefined;
      }
    }
    ctx.threadPath = path;
    try {
      const limit = req<number>(tuning, 'context.thread.repliesLimit');
      const replies = await deps.threadReplies(parent.rootId, limit);
      const mine = replies
        .filter((p) => p.authorId === entity.profile.userId && !pathIds.has(p.id))
        .sort((a, b) => a.createdAt - b.createdAt)
        .map((p) => toEntry(p, entity));
      if (mine.length) ctx.selfInThread = mine;
    } catch {
      /* 串回复取数失败：只有路径也够用 */
    }
  }

  return ctx;
}

function toEntry(p: WorldPost, entity: Entity): ThreadEntry {
  return {
    id: p.id,
    ...(p.authorHandle !== undefined ? { authorHandle: p.authorHandle } : {}),
    ...(p.authorName !== undefined ? { authorName: p.authorName } : {}),
    text: p.text,
    isSelf: p.authorId === entity.profile.userId,
    simTime: p.createdAt,
  };
}

// ─── 渲染共用件（persona-prompt 的块与 CA 简报共用同一形态）───

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;

/** 模拟时间 → 「M-D 周X HH:mm」；自定义历法世界月份换显示名（「杏月15日 周X HH:mm」）。 */
export function fmtSimTime(ms: number): string {
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${formatWorldMonthDay(ms, worldCalendar())} ${WEEKDAYS[d.getDay()]} ${hh}:${mm}`;
}

/** 自我时间线块正文（旧→新）。[post N] 是帖子 id，供回合工具指认（如引用自己的旧帖）。 */
export function renderSelfTimeline(posts: SelfPost[]): string {
  return posts
    .map((p) => `-${p.id ? `[post ${p.id}]` : ''}（${fmtSimTime(p.simTime)}${p.isReply ? '，回复' : ''}，赞${p.likeCount} 回${p.replyCount}）${p.text}`)
    .join('\n');
}

/** 首页时间线块正文（新→旧）。[post N] 是原帖 id，供回合工具指认（赞/回/引用/转发的都是原帖）。 */
export function renderFeed(feed: FeedEntry[]): string {
  return feed
    .map((p) => {
      const who = p.authorName ? `${p.authorName} (@${p.authorHandle ?? '?'})` : p.authorHandle ? `@${p.authorHandle}` : '有人';
      const head = p.repostedBy ? `${p.repostedBy} 转发了 ${who}` : who;
      return `- [post ${p.id}] ${head}（${fmtSimTime(p.simTime)}，赞${p.likeCount} 回${p.replyCount}）：${p.text}`;
    })
    .join('\n');
}

/** 近身事件块正文（窗口内，旧→新）。带 postId 的事件渲染 [post N]，供回合工具指认。 */
export function renderRecentEvents(events: StatusEvent[], nowSim: number, windowMs: number): string {
  return events
    .filter((ev) => nowSim - ev.simTime <= windowMs)
    .map((ev) => `-（${fmtSimTime(ev.simTime)}）${ev.postId ? `[post ${ev.postId}] ` : ''}${ev.description}`)
    .join('\n');
}

/**
 * 私密生活线的相关性门控（设计 m5-context-assembly §7.3）：私密条目默认不进 RP 上下文，仅当
 * ① 推演标了 affectsMood（当前正影响她的情绪表达），或 ② 本次触发内容触到该条目（触发文本
 * 与条目标题有词面重叠）时带入。带入时与公开条目同样渲染——写成"这是你日子的一部分"、不标秘密。
 */
export function gateLifeLines(lines: LifeLineEntry[], triggerText: string): LifeLineEntry[] {
  return lines.filter((l) => {
    if (l.archived) return false;
    if (l.visibility !== 'private') return true;
    if (l.affectsMood) return true;
    return titleTokens(l.title).some((tok) => triggerText.includes(tok));
  });
}

/** 标题拆词：各连续词段的全部二字滑窗（中文无空格分词，按二字窗做词面匹配；偶发多放行一条私密线无害）。 */
function titleTokens(title: string): string[] {
  const tokens: string[] = [];
  for (const seg of title.split(/[\s，。、！？「」『』（）()：:；;·…—-]+/)) {
    for (let i = 0; i + 2 <= seg.length; i++) tokens.push(seg.slice(i, i + 2));
  }
  return tokens;
}

/** 生活线块正文（每条：标题 + 起讫时间 + 写满的现状叙述）。RP/CA/Status 共用同一形态。 */
export function renderLifeLines(lines: LifeLineEntry[]): string {
  return lines
    .map((l) => `- ${l.title}（自 ${fmtSimTime(l.startedAt)}，更新于 ${fmtSimTime(l.updatedAt)}）：${l.status}`)
    .join('\n');
}

/** 串上文块正文：路径按楼层标注，自己的发言标「你」；每层带 [post N] 供回合工具指认。 */
export function renderThread(path: ThreadEntry[], selfInThread?: ThreadEntry[]): string {
  const who = (e: ThreadEntry): string =>
    e.isSelf ? '你' : e.authorName ? `${e.authorName}（@${e.authorHandle ?? '?'}）` : `@${e.authorHandle ?? '?'}`;
  const lines = path.map((e, i) => {
    const label = i === 0 ? '楼主' : i === path.length - 1 ? '被回复的这条' : `第${i + 1}层`;
    return `${label} [post ${e.id}] ${who(e)}：「${e.text}」`;
  });
  if (selfInThread?.length) {
    lines.push(`你在这串里还说过：${selfInThread.map((e) => `[post ${e.id}]「${e.text}」`).join('、')}`);
  }
  return lines.join('\n');
}
