import type { CreateScheduledPostRequest, UpdateScheduledPostRequest } from '@socialsim/shared';
import type { FastifyInstance, preHandlerHookHandler } from 'fastify';
import { REQUIRE_JWT, envelope, ref } from '../../core/openapi/swagger.js';
import { ScheduledPostsController } from './scheduled-posts.controller.js';
import type { ScheduledPostsService } from './scheduled-posts.service.js';

const mediaIdsSchema = {
  type: 'array',
  items: { type: 'integer', minimum: 1 },
  maxItems: 20,
  uniqueItems: true,
} as const;

const createBodySchema = {
  type: 'object',
  required: ['content', 'scheduledAt'],
  additionalProperties: false,
  properties: {
    content: { type: 'string', maxLength: 1000 },
    scheduledAt: { type: 'integer', description: '到点发出的世界模拟时间（unix 毫秒），须晚于当前世界时间' },
    replyToId: { type: 'integer' },
    quoteOfId: { type: 'integer' },
    mediaIds: mediaIdsSchema,
  },
} as const;

const updateBodySchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    content: { type: 'string', maxLength: 1000 },
    scheduledAt: { type: 'integer' },
    mediaIds: mediaIdsSchema,
  },
} as const;

const idParamsSchema = {
  type: 'object',
  required: ['id'],
  properties: { id: { type: 'integer' } },
} as const;

const listQuerySchema = {
  type: 'object',
  additionalProperties: false,
  properties: { status: { type: 'string', enum: ['pending', 'published', 'failed'] } },
} as const;

export interface ScheduledPostsRoutesDeps {
  scheduledPostsService: ScheduledPostsService;
  requireAuth: preHandlerHookHandler;
}

export function registerScheduledPostsRoutes(app: FastifyInstance, deps: ScheduledPostsRoutesDeps): void {
  const controller = new ScheduledPostsController(deps.scheduledPostsService);

  app.post<{ Body: CreateScheduledPostRequest }>(
    '/api/posts/scheduled',
    {
      preHandler: deps.requireAuth,
      schema: {
        tags: ['posts'],
        summary: '建定时帖（到设定的世界时间自动发出）',
        operationId: 'createScheduledPost',
        security: REQUIRE_JWT,
        body: createBodySchema,
        response: { 201: envelope('scheduled', 'ScheduledPostView') },
      },
    },
    controller.create,
  );

  app.get<{ Querystring: { status?: 'pending' | 'published' | 'failed' } }>(
    '/api/posts/scheduled',
    {
      preHandler: deps.requireAuth,
      schema: {
        tags: ['posts'],
        summary: '我的定时帖（缺省列全部，status 可筛）',
        operationId: 'listScheduledPosts',
        security: REQUIRE_JWT,
        querystring: listQuerySchema,
        response: { 200: { type: 'object', additionalProperties: true, properties: { items: { type: 'array', items: ref('ScheduledPostView') } } } },
      },
    },
    controller.listMine,
  );

  app.patch<{ Params: { id: number }; Body: UpdateScheduledPostRequest }>(
    '/api/posts/scheduled/:id',
    {
      preHandler: deps.requireAuth,
      schema: {
        tags: ['posts'],
        summary: '改一条待发的定时帖（仅本人、仅待发）',
        operationId: 'updateScheduledPost',
        security: REQUIRE_JWT,
        params: idParamsSchema,
        body: updateBodySchema,
        response: { 200: envelope('scheduled', 'ScheduledPostView') },
      },
    },
    controller.update,
  );

  app.delete<{ Params: { id: number } }>(
    '/api/posts/scheduled/:id',
    {
      preHandler: deps.requireAuth,
      schema: {
        tags: ['posts'],
        summary: '取消一条待发的定时帖（仅本人、仅待发）',
        operationId: 'cancelScheduledPost',
        security: REQUIRE_JWT,
        params: idParamsSchema,
      },
    },
    controller.cancel,
  );
}
