import type { CreatePostRequest } from '@socialsim/shared';
import type { FastifyInstance, preHandlerHookHandler } from 'fastify';
import { OPTIONAL_JWT, REQUIRE_JWT, envelope, pageOf } from '../../core/openapi/swagger.js';
import { PostsController } from './posts.controller.js';
import type { PostsService } from './posts.service.js';

const createPostBodySchema = {
  type: 'object',
  required: ['content'],
  additionalProperties: false,
  properties: {
    content: { type: 'string', maxLength: 1000 },
    replyToId: { type: 'integer' },
    quoteOfId: { type: 'integer' },
    mediaIds: {
      type: 'array',
      items: { type: 'integer', minimum: 1 },
      // 与 media.service 的 MAX_PER_POST 一致
      maxItems: 20,
      uniqueItems: true,
    },
  },
} as const;

const recordViewsBodySchema = {
  type: 'object',
  required: ['ids'],
  additionalProperties: false,
  properties: {
    ids: {
      type: 'array',
      items: { type: 'integer', minimum: 1 },
      minItems: 1,
      maxItems: 100,
      uniqueItems: true,
    },
  },
} as const;

const idParamsSchema = {
  type: 'object',
  required: ['id'],
  properties: { id: { type: 'integer' } },
} as const;

const pageQuerySchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    cursor: { type: 'string' },
    limit: { type: 'integer', minimum: 1, maximum: 50 },
  },
} as const;

const userPostsQuerySchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    cursor: { type: 'string' },
    limit: { type: 'integer', minimum: 1, maximum: 50 },
    type: { type: 'string', enum: ['posts', 'replies'] },
    from: { type: 'integer', description: '只取 created_at ≥ from 的帖（模拟时间 ms，时间轴按窗口取回复）' },
    to: { type: 'integer', description: '只取 created_at ≤ to 的帖（模拟时间 ms）' },
  },
} as const;

const interactionsQuerySchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    cursor: { type: 'string' },
    limit: { type: 'integer', minimum: 1, maximum: 50 },
    q: { type: 'string', minLength: 1, maxLength: 100, description: '关键字（正文子串匹配）' },
    from: { type: 'integer', description: '只取 created_at ≥ from 的帖（模拟时间 ms）' },
    to: { type: 'integer', description: '只取 created_at ≤ to 的帖（模拟时间 ms）' },
  },
} as const;

export interface PostsRoutesDeps {
  postsService: PostsService;
  requireAuth: preHandlerHookHandler;
  optionalAuth: preHandlerHookHandler;
}

export function registerPostsRoutes(app: FastifyInstance, deps: PostsRoutesDeps): void {
  const controller = new PostsController(deps.postsService);

  app.post<{ Body: CreatePostRequest }>(
    '/api/posts',
    {
      preHandler: deps.requireAuth,
      schema: {
        tags: ['posts'],
        summary: '发帖',
        operationId: 'createPost',
        security: REQUIRE_JWT,
        body: createPostBodySchema,
        response: { 201: envelope('post', 'PostView') },
      },
    },
    controller.create,
  );
  app.get<{ Params: { id: number } }>(
    '/api/posts/:id',
    {
      preHandler: deps.optionalAuth,
      schema: {
        tags: ['posts'],
        summary: '单帖详情（删除返墓碑）',
        operationId: 'getPostById',
        security: OPTIONAL_JWT,
        params: idParamsSchema,
        response: { 200: envelope('post', 'PostView') },
      },
    },
    controller.getById,
  );
  app.get<{ Params: { id: number }; Querystring: { cursor?: string; limit?: number; children?: number; folded?: boolean } }>(
    '/api/posts/:id/replies',
    {
      preHandler: deps.optionalAuth,
      schema: {
        tags: ['posts'],
        summary: '某帖的回复（children>0 时每条附楼中楼部分展开；folded=true 列折叠回复）',
        operationId: 'listPostReplies',
        security: OPTIONAL_JWT,
        params: idParamsSchema,
        querystring: {
          type: 'object',
          additionalProperties: false,
          properties: {
            cursor: { type: 'string' },
            limit: { type: 'integer', minimum: 1, maximum: 50 },
            children: {
              type: 'integer',
              minimum: 0,
              maximum: 5,
              description:
                '每条回复附带的楼中楼条数（沿对话链下钻：楼主回复优先→层主互回次之，链走完用其他直接子回复补足）；缺省 0 不附带',
            },
            folded: {
              type: 'boolean',
              description: 'true = 只列折叠回复（"被折叠的更多回复"，平铺无楼中楼）；缺省列常规回复（不含折叠）',
            },
          },
        } as const,
        response: { 200: pageOf('PostView') },
      },
    },
    controller.listReplies,
  );
  app.get<{
    Params: { handle: string };
    Querystring: { cursor?: string; limit?: number; type?: 'posts' | 'replies'; from?: number; to?: number };
  }>(
    '/api/users/:handle/posts',
    {
      preHandler: deps.optionalAuth,
      schema: {
        tags: ['posts'],
        summary: '某账号的帖',
        operationId: 'listUserPosts',
        security: OPTIONAL_JWT,
        querystring: userPostsQuerySchema,
        response: { 200: pageOf('PostView') },
      },
    },
    controller.listByHandle,
  );
  app.get<{
    Params: { handle: string; other: string };
    Querystring: { cursor?: string; limit?: number; q?: string; from?: number; to?: number };
  }>(
    '/api/users/:handle/interactions-with/:other',
    {
      preHandler: deps.optionalAuth,
      schema: {
        tags: ['posts'],
        summary: '两账号之间的历史互动帖（双向回复与引用，可按关键字/时间范围过滤）',
        operationId: 'listUserInteractions',
        security: OPTIONAL_JWT,
        querystring: interactionsQuerySchema,
        response: { 200: pageOf('PostView') },
      },
    },
    controller.listInteractionsWith,
  );
  app.get<{ Params: { handle: string }; Querystring: { cursor?: string; limit?: number } }>(
    '/api/users/:handle/likes',
    {
      preHandler: deps.optionalAuth,
      schema: {
        tags: ['posts'],
        summary: '某账号点赞过的帖',
        operationId: 'listUserLikes',
        security: OPTIONAL_JWT,
        querystring: pageQuerySchema,
        response: { 200: pageOf('PostView') },
      },
    },
    controller.listLikedByHandle,
  );
  app.get<{ Params: { handle: string }; Querystring: { cursor?: string; limit?: number } }>(
    '/api/users/:handle/media',
    {
      preHandler: deps.optionalAuth,
      schema: {
        tags: ['posts'],
        summary: '某账号的含媒体帖',
        operationId: 'listUserMedia',
        security: OPTIONAL_JWT,
        querystring: pageQuerySchema,
        response: { 200: pageOf('PostView') },
      },
    },
    controller.listMediaByHandle,
  );
  app.delete<{ Params: { id: number } }>(
    '/api/posts/:id',
    {
      preHandler: deps.requireAuth,
      schema: {
        tags: ['posts'],
        summary: '删帖（仅本人）',
        operationId: 'deletePost',
        security: REQUIRE_JWT,
        params: idParamsSchema,
      },
    },
    controller.delete,
  );
  app.post<{ Params: { id: number } }>(
    '/api/posts/:id/pin',
    {
      preHandler: deps.requireAuth,
      schema: {
        tags: ['posts'],
        summary: '置顶',
        operationId: 'pinPost',
        security: REQUIRE_JWT,
        params: idParamsSchema,
      },
    },
    controller.pin,
  );
  app.delete<{ Params: { id: number } }>(
    '/api/posts/:id/pin',
    {
      preHandler: deps.requireAuth,
      schema: {
        tags: ['posts'],
        summary: '取消置顶',
        operationId: 'unpinPost',
        security: REQUIRE_JWT,
        params: idParamsSchema,
      },
    },
    controller.unpin,
  );
  // 曝光上报：匿名也计数（optionalAuth 同时兼容不带 Authorization 头的 sendBeacon）
  app.post<{ Body: { ids: number[] } }>(
    '/api/posts/views',
    {
      preHandler: deps.optionalAuth,
      schema: {
        tags: ['posts'],
        summary: '曝光计数上报',
        operationId: 'recordPostViews',
        security: OPTIONAL_JWT,
        body: recordViewsBodySchema,
      },
    },
    controller.recordViews,
  );
}
