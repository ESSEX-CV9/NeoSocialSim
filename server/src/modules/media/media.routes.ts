import type { FastifyInstance, preHandlerHookHandler } from 'fastify';
import { REQUIRE_JWT, ref } from '../../core/openapi/swagger.js';
import { MediaController } from './media.controller.js';
import type { MediaService } from './media.service.js';

const fileParamsSchema = {
  type: 'object',
  required: ['id'],
  properties: { id: { type: 'integer' } },
} as const;

const fileQuerySchema = {
  type: 'object',
  required: ['w'],
  additionalProperties: false,
  properties: { w: { type: 'string', minLength: 1 } },
} as const;

export interface MediaRoutesDeps {
  mediaService: MediaService;
  requireAuth: preHandlerHookHandler;
}

const fromUrlBodySchema = {
  type: 'object',
  required: ['url'],
  additionalProperties: false,
  properties: {
    url: { type: 'string', minLength: 1, maxLength: 2048 },
    source: { type: 'string', maxLength: 50 },
  },
} as const;

export function registerMediaRoutes(app: FastifyInstance, deps: MediaRoutesDeps): void {
  const controller = new MediaController(deps.mediaService);

  app.post(
    '/api/media/upload',
    {
      preHandler: deps.requireAuth,
      schema: {
        tags: ['media'],
        summary: '上传文件',
        operationId: 'uploadMedia',
        security: REQUIRE_JWT,
        response: { 200: ref('MediaView') },
      },
    },
    controller.upload,
  );
  app.post<{ Body: { url: string; source?: string } }>(
    '/api/media/from-url',
    {
      preHandler: deps.requireAuth,
      schema: {
        tags: ['media'],
        summary: '外链下载入库',
        operationId: 'importMediaFromUrl',
        security: REQUIRE_JWT,
        body: fromUrlBodySchema,
        response: { 200: ref('MediaView') },
      },
    },
    controller.fromUrl,
  );
  // 我的媒体库（owner = 当前登录账号）：供 NPC 设计器经 login-as 票据浏览/挑图。
  app.get<{ Querystring: { cursor?: string; limit?: number } }>(
    '/api/media/library',
    {
      preHandler: deps.requireAuth,
      schema: {
        tags: ['media'],
        summary: '我的媒体库（游标分页）',
        operationId: 'listMyMedia',
        security: REQUIRE_JWT,
        querystring: {
          type: 'object',
          additionalProperties: false,
          properties: {
            cursor: { type: 'string' },
            limit: { type: 'integer', minimum: 1, maximum: 60 },
          },
        },
        response: { 200: { type: 'object', additionalProperties: true } },
      },
    },
    controller.library,
  );
  // 公开：<img>/<video> 标签无法携带 Authorization 头
  app.get<{ Params: { id: number }; Querystring: { w: string } }>(
    '/api/media/:id/file',
    {
      schema: {
        tags: ['media'],
        summary: '媒体文件流',
        operationId: 'getMediaFile',
        params: fileParamsSchema,
        querystring: fileQuerySchema,
      },
    },
    controller.file,
  );
}
