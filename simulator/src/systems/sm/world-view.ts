import type { PoolShape } from '@socialsim/shared';
import type { ApiClient } from '../../api-client.js';
import type { NpcStateStore } from '../../state/npc-state-store.js';
import type { PostTopic, Sentiment } from '../../state/inner-state.js';
import type { AttentionTier } from './attention.js';

/**
 * 引擎读真站的"帖子视图"：把社交站 PostView 映射成状态机期望的形态（对应 sim-lab 的 LabPost）。
 * 真站没有的引擎注解（scene/mode/sentiment/topic/birthSceneHeat/rootId）从 sim_post_meta 回贴——
 * 那是"我们自己发的帖"才有；外来帖（真人/他世界）无注解，当水贴处理（relevance 给 universal 权重）。
 */
export interface WorldPost {
  id: string;
  authorId: string;
  /** 作者 handle / 昵称（来自 PostView.author；关系下行桥按 handle 找对方专属档）。 */
  authorHandle?: string;
  authorName?: string;
  text: string;
  shape: PoolShape;
  createdAt: number;
  replyToId?: string;
  rootId: string;
  scene?: string;
  mode?: string;
  sentiment?: Sentiment;
  topic?: PostTopic;
  birthSceneHeat?: number;
  /** 正文来源注解（我们发的帖才有）：半 LLM 回帖路由按它判"父帖是不是罐头/模板贴"。真人帖无此字段。 */
  source?: 'pool' | 'llm' | 'inventory';
  /** 注意力档位（顶层帖才有：high/mid/low）。真人升档扫描 / 级联判档读它。真人帖无此字段。 */
  attentionTier?: AttentionTier;
  /** 真实计数（来自 PostView，Phase 2 可见度直接用真实曝光；Phase 3 注水叠加于其上）。 */
  likeCount: number;
  replyCount: number;
  viewCount: number;
}

/**
 * 每 tick 的真站读窗：一次全局流取数，全 NPC 共享；按需拉单帖/串回复。**不持久、非 World 类、无后端接缝。**
 * 写（发帖/赞/回复）不在此——由行为系统直接走 ApiClient（见 posting/reply）。
 */
export class WorldView {
  private byId = new Map<string, WorldPost>();
  private feed: WorldPost[] = [];

  constructor(private api: ApiClient, private store: NpcStateStore) {}

  /** 拉一次全局流（顶层帖，按新近倒序），映射并填充缓存。每 tick 调一次、全 NPC 共享。 */
  async refresh(limit: number): Promise<void> {
    this.byId.clear();
    this.feed = [];
    let items: unknown[] = [];
    try {
      const res = await this.api.getTimeline(undefined, limit, 'global');
      items = res.items ?? [];
    } catch {
      return; // 取数失败：本 tick 空视图，NPC 维护内态但无浏览候选
    }
    for (const it of items) {
      const pv = (it as { post?: unknown }).post ?? it; // TimelineItem.post，或直接 PostView
      const wp = this.toWorldPost(pv);
      if (wp && !this.byId.has(wp.id)) {
        this.byId.set(wp.id, wp);
        this.feed.push(wp);
      }
    }
  }

  /** 最近 limit 条（已是新近倒序）。 */
  recentPosts(limit: number): WorldPost[] {
    return this.feed.slice(0, limit);
  }

  /** 取单帖：缓存命中即返，否则拉真站。 */
  async postById(id: string): Promise<WorldPost | undefined> {
    const c = this.byId.get(id);
    if (c) return c;
    try {
      const r = await this.api.getPost(id);
      const wp = this.toWorldPost((r as { post?: unknown }).post ?? r);
      if (wp) this.byId.set(wp.id, wp);
      return wp ?? undefined;
    } catch {
      return undefined;
    }
  }

  /** 取某串（rootId）的回复，InThread 追串用。 */
  async threadReplies(rootId: string, limit: number): Promise<WorldPost[]> {
    try {
      const res = await this.api.getPostReplies(rootId, limit);
      return (res.items ?? []).map((pv) => this.toWorldPost(pv)).filter((p): p is WorldPost => p !== null);
    } catch {
      return [];
    }
  }

  private toWorldPost(raw: unknown): WorldPost | null {
    const pv = raw as {
      id?: number | string;
      author?: { id?: number | string; handle?: string; displayName?: string };
      authorId?: number | string;
      content?: string;
      replyToId?: number | string | null;
      quoteOfId?: number | string | null;
      createdAt?: number;
      likeCount?: number;
      replyCount?: number;
      viewCount?: number;
    };
    if (pv?.id === undefined || pv?.id === null) return null;
    const id = String(pv.id);
    const authorId = String(pv.author?.id ?? pv.authorId ?? '');
    const shape: PoolShape = pv.replyToId != null ? 'reply' : pv.quoteOfId != null ? 'quote' : 'standalone';
    const meta = this.store.getPostMeta(id);
    const replyToId = pv.replyToId != null ? String(pv.replyToId) : undefined;
    const rootId = shape === 'standalone' ? id : (meta?.rootId ?? replyToId ?? id);
    const wp: WorldPost = {
      id,
      authorId,
      text: pv.content ?? '',
      shape,
      createdAt: pv.createdAt ?? 0,
      rootId,
      likeCount: pv.likeCount ?? 0,
      replyCount: pv.replyCount ?? 0,
      viewCount: pv.viewCount ?? 0,
    };
    if (replyToId !== undefined) wp.replyToId = replyToId;
    if (pv.author?.handle) wp.authorHandle = pv.author.handle;
    if (pv.author?.displayName) wp.authorName = pv.author.displayName;
    if (meta?.scene !== undefined) wp.scene = meta.scene;
    if (meta?.mode !== undefined) wp.mode = meta.mode;
    if (meta?.sentiment !== undefined) wp.sentiment = meta.sentiment as Sentiment;
    if (meta?.topic !== undefined) wp.topic = meta.topic;
    if (meta?.birthSceneHeat !== undefined) wp.birthSceneHeat = meta.birthSceneHeat;
    if (meta?.source !== undefined) wp.source = meta.source;
    if (meta?.attentionTier !== undefined) wp.attentionTier = meta.attentionTier;
    return wp;
  }
}
