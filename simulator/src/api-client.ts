import type { NpcProfile, SimulatorHeartbeat } from '@socialsim/shared';

/**
 * HTTP API client for the simulator to interact with the social site.
 * All operations go through the same API that real users use.
 */

export interface ApiClientConfig {
  baseUrl: string;
}

export interface LoginResult {
  token: string;
  user: { id: string; handle: string; displayName: string };
}

/** 活动世界 npc 档案 = 被驱动账号的完整驱动配置（GET /api/admin/npc-profiles 形态）。 */
export type NpcProfileDto = NpcProfile;

/** GET /api/admin/worlds/active 形态：含世界 id、时钟（流速/暂停态）与历法。 */
export interface ActiveWorld {
  meta: {
    id: string;
    clock: { simTimeMs: number; scale: number; paused: boolean };
    calendar?: { label: string; yearOffset?: number; eraName?: string; monthNames?: string[] };
  };
  simTimeMs: number;
}

export class ApiClient {
  private baseUrl: string;

  constructor(config: ApiClientConfig) {
    this.baseUrl = config.baseUrl.replace(/\/$/, '');
  }

  async login(handle: string, password: string): Promise<LoginResult> {
    const res = await this.post('/api/auth/login', { handle, password });
    return res as LoginResult;
  }

  /**
   * 发帖。replyToId=回复、quoteOfId=引用（服务端互斥，二者同给 400——调用方先保证只给一个）；
   * mediaIds=已入库附件（服务端 integer[]，≤20，有媒体时 content 可空）。
   */
  async createPost(token: string, content: string, replyToId?: string, quoteOfId?: string, mediaIds?: string[]): Promise<{ id: string }> {
    const body: Record<string, unknown> = { content };
    if (replyToId) body.replyToId = replyToId;
    if (quoteOfId) body.quoteOfId = quoteOfId;
    if (mediaIds?.length) body.mediaIds = mediaIds.map((m) => Number(m));
    const res = await this.post('/api/posts', body, token) as { post: { id: string | number } };
    return { id: String(res.post.id) };
  }

  /**
   * 定时发布（本人 token，走网站的定时帖功能——与真人同一 API）：写好锁定内容，到 scheduledAt
   * 这个世界时间由服务端自动发出。服务端形态是 `201 { scheduled: ScheduledPostView }`。
   */
  async createScheduledPost(
    token: string,
    input: { content: string; scheduledAt: number; replyToId?: string; quoteOfId?: string; mediaIds?: string[] },
  ): Promise<{ id: number }> {
    const body: Record<string, unknown> = { content: input.content, scheduledAt: input.scheduledAt };
    if (input.replyToId) body.replyToId = Number(input.replyToId);
    if (input.quoteOfId) body.quoteOfId = Number(input.quoteOfId);
    if (input.mediaIds?.length) body.mediaIds = input.mediaIds.map((m) => Number(m));
    const res = (await this.post('/api/posts/scheduled', body, token)) as { scheduled: { id: number } };
    return { id: res.scheduled.id };
  }

  /**
   * 关键字搜图（本人 token）。返回原始候选（url/preview/source/title/width/height）——
   * 给 LLM 前须经 media-tools 整形编号，别整包塞上下文。
   */
  async searchMedia(token: string, q: string, opts?: { source?: string; rating?: string }): Promise<{ results: any[] }> {
    const params = new URLSearchParams({ q });
    if (opts?.source) params.set('source', opts.source);
    if (opts?.rating) params.set('rating', opts.rating);
    return await this.get(`/api/media-search?${params}`, token);
  }

  /**
   * 外链下载入库（本人 token）→ MediaView（id 供带 mediaIds 发帖；pixiv 等防盗链 Referer 由服务端按 host 规则处理）。
   * 服务端实际响应是 `201 { media: MediaView }` 包装（controller 核对过，勿按 OpenAPI 摘要臆测）。
   */
  async mediaFromUrl(token: string, url: string, source?: string): Promise<{ id: number; type: string; url: string; alt?: string | null }> {
    const body: Record<string, string> = { url };
    if (source) body.source = source;
    const res = await this.post('/api/media/from-url', body, token) as { media: { id: number; type: string; url: string; alt?: string | null } };
    return res.media;
  }

  /** 单条媒体视图（GET /api/media/:id，`{ media }` 包装）——读已入库媒体的 alt/缩略图地址用。 */
  async getMedia(token: string, id: string): Promise<{ id: number; type: string; url: string; alt?: string | null }> {
    const res = await this.get(`/api/media/${id}`, token) as { media: { id: number; type: string; url: string; alt?: string | null } };
    return res.media;
  }

  /** 写媒体替代文字（PATCH /api/media/:id/alt，本人）——视觉描述沉淀（同图只看一次）。 */
  async updateMediaAlt(token: string, id: string, alt: string): Promise<void> {
    await this.patch(`/api/media/${id}/alt`, { alt }, token);
  }

  /** 设头像（PATCH /api/users/me，本人 token）——氛围号建号后挂搜来的图。服务端校验 media 属本人（from-url 上传的天然满足）。 */
  async setAvatar(token: string, avatarMediaId: number): Promise<void> {
    await this.patch('/api/users/me', { avatarMediaId }, token);
  }

  /** 相对路径 → 绝对地址（取媒体文件字节用；已是绝对地址原样返回）。 */
  absoluteUrl(path: string): string {
    return /^https?:\/\//.test(path) ? path : `${this.baseUrl}${path}`;
  }

  /** 外链图经服务端预览代理取字节的地址（防盗链 Referer 与出网代理都在服务端处理）。 */
  previewProxyUrl(url: string): string {
    return `${this.baseUrl}/api/media-search/preview?url=${encodeURIComponent(url)}`;
  }

  async likePost(token: string, postId: string): Promise<void> {
    await this.post(`/api/posts/${postId}/like`, {}, token);
  }

  async unlikePost(token: string, postId: string): Promise<void> {
    await this.delete(`/api/posts/${postId}/like`, token);
  }

  async repost(token: string, postId: string): Promise<void> {
    await this.post(`/api/posts/${postId}/repost`, {}, token);
  }

  /** 关注（POST /api/users/:handle/follow）。服务端按 **handle** 解析目标——传 userId 会解析错人或 404。 */
  async follow(token: string, handle: string): Promise<void> {
    await this.post(`/api/users/${encodeURIComponent(handle)}/follow`, {}, token);
  }

  /** 取关（DELETE /api/users/:handle/follow），同样按 handle。 */
  async unfollow(token: string, handle: string): Promise<void> {
    await this.delete(`/api/users/${encodeURIComponent(handle)}/follow`, token);
  }

  // ── 私信（m5-behavior-parity §4；形态按 messages.controller 的 reply.send 核对）──

  /** 会话列表（GET /api/messages/conversations?filter= → { items: ConversationView[], nextCursor }）。 */
  async listConversations(token: string, filter: 'inbox' | 'unread' | 'requests' | 'hidden' = 'inbox', limit = 20): Promise<{ items: any[]; nextCursor: string | null }> {
    return await this.get(`/api/messages/conversations?filter=${filter}&limit=${limit}`, token);
  }

  /** 某会话的消息页（GET .../:id/messages → { items: MessageView[], nextCursor }，游标新→旧）。 */
  async listMessages(token: string, conversationId: number | string, limit = 30, cursor?: string): Promise<{ items: any[]; nextCursor: string | null }> {
    const params = new URLSearchParams({ limit: String(limit) });
    if (cursor) params.set('cursor', cursor);
    return await this.get(`/api/messages/conversations/${conversationId}/messages?${params}`, token);
  }

  /** 发一条私信（POST .../:id/messages → { message: MessageView }）。 */
  async sendMessage(token: string, conversationId: number | string, content: string): Promise<{ message: any }> {
    return (await this.post(`/api/messages/conversations/${conversationId}/messages`, { content }, token)) as { message: any };
  }

  /** 标记会话已读到某条消息（POST .../:id/read；缺 messageId = 读到最新）。 */
  async markConversationRead(token: string, conversationId: number | string, messageId?: number): Promise<void> {
    await this.post(`/api/messages/conversations/${conversationId}/read`, messageId !== undefined ? { messageId } : {}, token);
  }

  /** 接受一条消息请求（陌生人来信在 requests 箱；回复前先收下——POST .../:id/accept）。 */
  async acceptConversation(token: string, conversationId: number | string): Promise<void> {
    await this.post(`/api/messages/conversations/${conversationId}/accept`, {}, token);
  }

  /** 建/取与某用户的 1v1 会话（POST /api/messages/conversations → { conversation: ConversationView }，主动私聊用）。 */
  async createConversation(token: string, userId: number | string): Promise<{ conversation: any }> {
    return (await this.post('/api/messages/conversations', { userId: Number(userId) }, token)) as { conversation: any };
  }

  /** 视频关键字搜索（GET /api/video/search → { results }：url/title/thumbnail/durationMs/source）。yt-dlp 未装等不可用时抛错。 */
  async videoSearch(token: string, q: string, source?: string): Promise<{ results: any[] }> {
    const params = new URLSearchParams({ q });
    if (source) params.set('source', source);
    return await this.get(`/api/video/search?${params}`, token);
  }

  /** 引入外站视频（POST /api/video/ingest）。嵌入站回 { embed: { embedUrl } }（无任务）；其余回 { task }（异步，轮询 videoTask）。 */
  async videoIngest(token: string, url: string, mode: 'auto' | 'download' | 'stream' = 'auto'): Promise<{ embed?: { embedUrl: string }; task?: { id: string } }> {
    return (await this.post('/api/video/ingest', { url, mode }, token)) as { embed?: { embedUrl: string }; task?: { id: string } };
  }

  /** 查一个视频引入任务（GET /api/video/tasks/:id → { task }：status done 时带 media.id）。 */
  async videoTask(token: string, id: string): Promise<{ task: { status: string; media?: { id: number | string }; errorMessage?: string } }> {
    return await this.get(`/api/video/tasks/${encodeURIComponent(id)}`, token);
  }

  /** 某用户的关注列表（GET /api/users/:handle/following，游标分页 { items, nextCursor }，UserSummary 带 id/handle）。 */
  async getFollowing(handle: string, limit = 50, cursor?: string, token?: string): Promise<{ items: any[]; nextCursor: string | null }> {
    const params = new URLSearchParams({ limit: String(limit) });
    if (cursor) params.set('cursor', cursor);
    return await this.get(`/api/users/${encodeURIComponent(handle)}/following?${params}`, token);
  }

  async getTimeline(token: string | undefined, limit = 20, feed: 'home' | 'global' = 'global'): Promise<{ items: any[]; nextCursor: string | null }> {
    return await this.get(`/api/timeline/${feed}?limit=${limit}`, token);
  }

  /** 某帖的回复（GET /api/posts/:id/replies），InThread 追串用。免鉴权（optionalAuth）。 */
  async getPostReplies(postId: string, limit = 30, token?: string): Promise<{ items: any[]; nextCursor: string | null }> {
    return await this.get(`/api/posts/${postId}/replies?limit=${limit}`, token);
  }

  /** 某用户最近的帖，可按发帖时间范围收窄。服务端路由按 **handle**（`/api/users/:handle/posts`）——传 userId 会 404。 */
  async getUserPosts(
    handle: string,
    token?: string,
    limit = 20,
    range?: { from?: number; to?: number },
  ): Promise<{ items: any[]; nextCursor: string | null }> {
    const params = new URLSearchParams({ limit: String(limit) });
    if (range?.from != null) params.set('from', String(range.from));
    if (range?.to != null) params.set('to', String(range.to));
    return await this.get(`/api/users/${encodeURIComponent(handle)}/posts?${params}`, token);
  }

  async getPost(postId: string, token?: string): Promise<any> {
    return await this.get(`/api/posts/${postId}`, token);
  }

  /** 搜帖，可按作者（handle）与发帖时间范围（模拟时间 ms）收窄；author 查无此人服务端返回空页。 */
  async searchPosts(
    query: string,
    token?: string,
    limit = 20,
    filter?: { author?: string; from?: number; to?: number },
  ): Promise<{ items: any[]; nextCursor: string | null }> {
    const params = new URLSearchParams({ q: query, limit: String(limit) });
    if (filter?.author) params.set('author', filter.author);
    if (filter?.from != null) params.set('from', String(filter.from));
    if (filter?.to != null) params.set('to', String(filter.to));
    return await this.get(`/api/search/posts?${params}`, token);
  }

  /** 两账号之间的历史互动帖（双向回复与引用），可按关键字/时间范围收窄。两个参数都是 handle。 */
  async getUserInteractions(
    handle: string,
    other: string,
    token?: string,
    limit = 20,
    filter?: { q?: string; from?: number; to?: number },
  ): Promise<{ items: any[]; nextCursor: string | null }> {
    const params = new URLSearchParams({ limit: String(limit) });
    if (filter?.q) params.set('q', filter.q);
    if (filter?.from != null) params.set('from', String(filter.from));
    if (filter?.to != null) params.set('to', String(filter.to));
    return await this.get(
      `/api/users/${encodeURIComponent(handle)}/interactions-with/${encodeURIComponent(other)}?${params}`,
      token,
    );
  }

  /** 该账号的通知流（须本人 token；游标基于通知 id，模拟时钟回拨安全）。送信员扫描入站互动用。 */
  async getNotifications(token: string, limit = 30, cursor?: string): Promise<{ items: any[]; nextCursor: string | null }> {
    const params = new URLSearchParams({ limit: String(limit) });
    if (cursor) params.set('cursor', cursor);
    return await this.get(`/api/notifications?${params}`, token);
  }

  async getUser(userId: string, token?: string): Promise<any> {
    return await this.get(`/api/users/${userId}`, token);
  }

  /** 公开账号资料（GET /api/users/:handle → { user }）：任何人在网站上看得到的公开面。 */
  async getUserByHandle(handle: string, token?: string): Promise<any> {
    return await this.get(`/api/users/${encodeURIComponent(handle)}`, token);
  }

  // --- Topics & Content Pools (admin) ---

  async getActiveTopics(adminToken: string): Promise<{ topics: any[] }> {
    return await this.get('/api/admin/topics?active=true', adminToken);
  }

  /** 列全部话题（含已退潮——剧情 agent 判断要不要复活用）。 */
  async getAllTopics(adminToken: string): Promise<{ topics: any[] }> {
    return await this.get('/api/admin/topics', adminToken);
  }

  /** 建一时话题（stage 由 server 置 emerging）。响应为裸 Topic 对象（controller 直 send，无包装）。 */
  async adminCreateTopic(
    adminToken: string,
    input: { title: string; description?: string; heat?: number; tags?: string[] },
  ): Promise<any> {
    return await this.post('/api/admin/topics', input, adminToken);
  }

  /** 改一时话题（heat/stage/tags/描述均可；stage 拨 peak/retired 由 server 打点）。响应为裸 Topic。 */
  async adminUpdateTopic(
    adminToken: string,
    id: number,
    fields: { title?: string; description?: string; stage?: string; heat?: number; tags?: string[] },
  ): Promise<any> {
    return await this.patch(`/api/admin/topics/${id}`, fields, adminToken);
  }

  async getFollowers(userId: string, token: string, limit = 50): Promise<{ items: any[] }> {
    return await this.get(`/api/users/${userId}/followers?limit=${limit}`, token);
  }

  // --- Admin APIs (simulator management key) ---

  async adminCreatePost(adminToken: string, body: {
    authorId: string;
    content: string;
    createdAt?: number;
    replyToId?: string;
    quoteOfId?: string;
    /** 折叠回复（"被折叠的更多回复"）：不加父帖回复数、不进常规回复列表；须与 replyToId 同用。 */
    folded?: boolean;
  }): Promise<{ id: string }> {
    return await this.post('/api/admin/posts', body, adminToken) as { id: string };
  }

  async adminBulkFollow(adminToken: string, pairs: Array<{ followerId: string; followeeId: string }>): Promise<void> {
    await this.post('/api/admin/follows', { pairs }, adminToken);
  }

  async adminCreateUser(adminToken: string, body: { handle: string; displayName: string; password?: string }): Promise<{
    id: number;
    handle: string;
    displayName: string;
    password: string;
  }> {
    return await this.post('/api/admin/users', body, adminToken) as { id: number; handle: string; displayName: string; password: string };
  }

  async getNpcProfiles(adminToken: string): Promise<{ profiles: NpcProfileDto[] }> {
    return await this.get('/api/admin/npc-profiles', adminToken) as { profiles: NpcProfileDto[] };
  }

  async adminLoginAs(adminToken: string, userId: number): Promise<{ token: string; userId: number; handle: string; displayName: string }> {
    return await this.post('/api/admin/login-as', { userId }, adminToken) as { token: string; userId: number; handle: string; displayName: string };
  }

  async getActiveWorld(): Promise<ActiveWorld | null> {
    try {
      return await this.get('/api/admin/worlds/active') as ActiveWorld;
    } catch {
      return null;
    }
  }

  /** 上报模拟器心跳（无鉴权；失败不抛，心跳丢一两次无所谓）。 */
  async reportSimulatorStatus(hb: SimulatorHeartbeat): Promise<void> {
    try {
      await this.post('/api/simulator/heartbeat', hb);
    } catch {
      // ignore — 心跳是尽力而为
    }
  }

  async adminUpdateCounts(adminToken: string, postId: string, deltas: {
    likeCount?: number;
    repostCount?: number;
    replyCount?: number;
    viewCount?: number;
  }): Promise<void> {
    await this.post(`/api/admin/posts/${postId}/counts`, deltas, adminToken);
  }

  /** 合成粉丝：绝对写入某账号的注入粉丝数（幂等，非增量）。 */
  async adminSetFollowerCount(adminToken: string, userId: string, injected: number): Promise<void> {
    await this.post(`/api/admin/users/${userId}/follower-count`, { injected }, adminToken);
  }

  // --- Low-level HTTP ---

  async get(path: string, token?: string): Promise<any> {
    const res = await fetch(`${this.baseUrl}${path}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!res.ok) throw new ApiError(res.status, await res.text(), path);
    return res.json();
  }

  private async post(path: string, body: unknown, token?: string): Promise<unknown> {
    const res = await fetch(`${this.baseUrl}${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new ApiError(res.status, await res.text(), path);
    const text = await res.text();
    return text ? JSON.parse(text) : undefined;
  }

  private async delete(path: string, token?: string): Promise<void> {
    const res = await fetch(`${this.baseUrl}${path}`, {
      method: 'DELETE',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!res.ok) throw new ApiError(res.status, await res.text(), path);
  }

  private async patch(path: string, body: unknown, token?: string): Promise<unknown> {
    const res = await fetch(`${this.baseUrl}${path}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new ApiError(res.status, await res.text(), path);
    const text = await res.text();
    return text ? JSON.parse(text) : undefined;
  }
}

export class ApiError extends Error {
  constructor(
    public status: number,
    public body: string,
    public path: string,
  ) {
    super(`API ${path} returned ${status}: ${body.slice(0, 200)}`);
  }
}
