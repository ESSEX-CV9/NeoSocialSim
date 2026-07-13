import path from 'node:path';
import { existsSync } from 'node:fs';
import fastifyJwt from '@fastify/jwt';
import fastifyMultipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyError, type FastifyInstance } from 'fastify';
import { config } from './config.js';
import { makeAuthOrAdmin, makeOptionalAuth, makeRequireAuth } from './core/auth/auth-guard.js';
import { AppError } from './core/errors/app-error.js';
import { registerSwagger } from './core/openapi/swagger.js';
import type { SseHub } from './core/events/sse-hub.js';
import type { WorldManager } from './core/world/world-manager.js';
import { registerAuthRoutes } from './modules/auth/auth.routes.js';
import { AuthService } from './modules/auth/auth.service.js';
import { registerBlocksRoutes } from './modules/blocks/blocks.routes.js';
import { BlocksService } from './modules/blocks/blocks.service.js';
import { registerFollowsRoutes } from './modules/follows/follows.routes.js';
import { FollowsService } from './modules/follows/follows.service.js';
import { registerInteractionsRoutes } from './modules/interactions/interactions.routes.js';
import { InteractionsService } from './modules/interactions/interactions.service.js';
import { LinkCardsService } from './modules/link-cards/link-cards.service.js';
import { registerMediaRoutes } from './modules/media/media.routes.js';
import { MediaService } from './modules/media/media.service.js';
import { registerMediaSearchRoutes } from './modules/media-search/media-search.routes.js';
import { MediaSearchService } from './modules/media-search/media-search.service.js';
import { readSearchConfig, videoSettings } from './modules/media-search/search-config.js';
import { registerMessagesRoutes } from './modules/messages/messages.routes.js';
import { MessagesService } from './modules/messages/messages.service.js';
import { registerNotificationsRoutes } from './modules/notifications/notifications.routes.js';
import { NotificationsService } from './modules/notifications/notifications.service.js';
import { registerPostsRoutes } from './modules/posts/posts.routes.js';
import { PostsService } from './modules/posts/posts.service.js';
import { registerScheduledPostsRoutes } from './modules/posts/scheduled-posts.routes.js';
import { ScheduledPostsService } from './modules/posts/scheduled-posts.service.js';
import { registerSearchRoutes } from './modules/search/search.routes.js';
import { SearchService } from './modules/search/search.service.js';
import { registerTimelineRoutes } from './modules/timeline/timeline.routes.js';
import { TimelineService } from './modules/timeline/timeline.service.js';
import { registerToolsRoutes } from './modules/tools/tools.routes.js';
import { ToolsService } from './modules/tools/tools.service.js';
import { registerUsersRoutes } from './modules/users/users.routes.js';
import { UsersService } from './modules/users/users.service.js';
import { registerVideoSearchRoutes } from './modules/video-search/video-search.routes.js';
import { VideoSearchService } from './modules/video-search/video-search.service.js';
import { registerWorldsRoutes } from './modules/worlds/worlds.routes.js';
import { registerAdminRoutes } from './modules/admin/admin.routes.js';
import { AdminService } from './modules/admin/admin.service.js';
import { LoreService } from './modules/admin/lore.service.js';
import { NpcService } from './modules/admin/npc.service.js';

const ADMIN_KEY = process.env.SOCIALSIM_ADMIN_KEY ?? 'dev-admin-key';
/** 定时帖到点发布的轮询间隔（真实时间）：到点后最多这么久就发出，跟随世界时钟。 */
const SCHEDULED_POLL_INTERVAL_MS = 15_000;

export interface AppDeps {
  worldManager: WorldManager;
  sseHub: SseHub;
  jwtSecret: string;
}

/** 组装层：创建实例、挂错误处理、构建各模块 service 并注册路由 */
export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({ logger: true });

  app.setErrorHandler((err: FastifyError | AppError, req, reply) => {
    if (err instanceof AppError) {
      reply.status(err.statusCode).send({ error: { code: err.code, message: err.message } });
      return;
    }
    if (err.validation) {
      reply.status(400).send({ error: { code: 'VALIDATION', message: err.message } });
      return;
    }
    // Fastify 自身的协议类错误（415/404/413…）保留原状态码，不伪装成 500
    if (err.statusCode && err.statusCode < 500) {
      reply.status(err.statusCode).send({ error: { code: err.code ?? 'BAD_REQUEST', message: err.message } });
      return;
    }
    req.log.error(err);
    reply.status(500).send({ error: { code: 'INTERNAL', message: '服务器内部错误' } });
  });

  // OpenAPI 文档生成器须在任何路由注册之前加载完，onRoute 钩子才能采集到全部路由（故 await）
  await registerSwagger(app);

  app.register(fastifyJwt, { secret: deps.jwtSecret });
  // multipart 是注册期静态上限，只做宽松硬顶；真实视频限额（可配置）在 media.service 校验
  app.register(fastifyMultipart, { limits: { fileSize: 512 * 1024 * 1024, files: 1 } });

  const { worldManager, sseHub } = deps;
  const requireAuth = makeRequireAuth(worldManager);
  const optionalAuth = makeOptionalAuth(worldManager);
  // 媒体图源/视频工具是实例级运维设置：网站前端用 JWT，运维工具（studio）用 admin key，两者都放行。
  const requireAuthOrAdmin = makeAuthOrAdmin(requireAuth, ADMIN_KEY);

  // 组装层穿针：视频限额/镜像源都存于 media-search.json，避免 media/tools 模块依赖 media-search
  const mediaService = new MediaService(worldManager, () => videoSettings(readSearchConfig()).maxBytes);
  const mediaSearchService = new MediaSearchService(worldManager);
  const toolsService = new ToolsService(() => readSearchConfig().tools ?? {});
  const videoSearchService = new VideoSearchService(worldManager, toolsService, mediaService);
  const linkCardsService = new LinkCardsService(worldManager, mediaService);
  const usersService = new UsersService(worldManager, mediaService);
  const authService = new AuthService(worldManager, usersService);
  const notificationsService = new NotificationsService(worldManager);
  const postsService = new PostsService(
    worldManager,
    usersService,
    notificationsService,
    mediaService,
    linkCardsService,
  );
  const scheduledPostsService = new ScheduledPostsService(worldManager, postsService, mediaService);
  const interactionsService = new InteractionsService(worldManager, postsService, notificationsService, usersService);
  const followsService = new FollowsService(worldManager, usersService, notificationsService);
  const blocksService = new BlocksService(worldManager, usersService, followsService);
  const timelineService = new TimelineService(worldManager, postsService, usersService);
  const searchService = new SearchService(worldManager, postsService, usersService);
  const messagesService = new MessagesService(worldManager, mediaService, linkCardsService, sseHub);

  app.get(
    '/api/health',
    { schema: { tags: ['meta'], summary: '健康检查', operationId: 'health' } },
    async () => ({ ok: true }),
  );

  registerWorldsRoutes(app, { worldManager });
  registerMediaRoutes(app, { mediaService, requireAuth });
  registerMediaSearchRoutes(app, { mediaSearchService, requireAuth: requireAuthOrAdmin });
  registerToolsRoutes(app, { toolsService, requireAuth: requireAuthOrAdmin });
  registerVideoSearchRoutes(app, { videoSearchService, requireAuth });
  registerAuthRoutes(app, { authService, worldManager, requireAuth });
  registerUsersRoutes(app, { usersService, requireAuth, optionalAuth });
  registerPostsRoutes(app, { postsService, requireAuth, optionalAuth });
  registerScheduledPostsRoutes(app, { scheduledPostsService, requireAuth });
  registerInteractionsRoutes(app, { interactionsService, requireAuth, optionalAuth });
  registerFollowsRoutes(app, { followsService, requireAuth });
  registerBlocksRoutes(app, { blocksService, requireAuth });
  registerNotificationsRoutes(app, { notificationsService, requireAuth });
  registerMessagesRoutes(app, { messagesService, sseHub, worldManager, requireAuth });
  registerTimelineRoutes(app, { timelineService, requireAuth, optionalAuth });
  registerSearchRoutes(app, { searchService, optionalAuth });

  const adminService = new AdminService(worldManager);
  const loreService = new LoreService(worldManager);
  const npcService = new NpcService(worldManager);
  registerAdminRoutes(app, { adminService, loreService, npcService, adminKey: ADMIN_KEY });

  // 定时帖到点发布：周期检查活动世界里到点的待发帖并发出（跟随世界时钟，不依赖模拟器）。
  const scheduledTimer = setInterval(() => void scheduledPostsService.runDue(), SCHEDULED_POLL_INTERVAL_MS);
  scheduledTimer.unref();
  app.addHook('onClose', async () => clearInterval(scheduledTimer));

  // 前端网站静态托管（打包正路）：仅当 SOCIALSIM_SERVE_CLIENT=1 且构建产物存在时开启——独立跑 server 行为不变。
  // wildcard:false + SPA 兜底：真实文件（index.html/assets）按路径命中；前端路由（/、/profile…）落 notFound → 回 index.html；
  // /api、/docs、/openapi、/media-file 等仍走各自路由或 JSON 404，不被前端页面吞掉。
  if (config.serveClient) {
    if (existsSync(path.join(config.clientDir, 'index.html'))) {
      await app.register(fastifyStatic, { root: config.clientDir, wildcard: false });
      app.setNotFoundHandler((req, reply) => {
        const isApi = req.url.startsWith('/api') || req.url.startsWith('/docs') || req.url.startsWith('/openapi');
        if (req.method === 'GET' && !isApi) return reply.sendFile('index.html');
        return reply.status(404).send({ error: { code: 'NOT_FOUND', message: 'Not found' } });
      });
      app.log.info(`serving client from ${config.clientDir}`);
    } else {
      app.log.warn(`SOCIALSIM_SERVE_CLIENT=1 but no build at ${config.clientDir} — run: npm run build -w client`);
    }
  }

  return app;
}
