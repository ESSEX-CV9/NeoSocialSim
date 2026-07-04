import type { FastifyInstance, preHandlerHookHandler } from 'fastify';
import { REQUIRE_JWT, envelope, ref } from '../../core/openapi/swagger.js';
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
  // 单条媒体视图（元数据含 alt；文件本体走 /file）
  app.get<{ Params: { id: number } }>(
    '/api/media/:id',
    {
      preHandler: deps.requireAuth,
      schema: {
        tags: ['media'],
        summary: '单条媒体视图',
        operationId: 'getMedia',
        security: REQUIRE_JWT,
        params: fileParamsSchema,
        response: { 200: envelope('media', 'MediaView') },
      },
    },
    controller.getOne,
  );
  // 替代文字（真实平台的图片 alt；视觉描述沉淀位，仅本人可写，空串清除）
  app.patch<{ Params: { id: number }; Body: { alt: string } }>(
    '/api/media/:id/alt',
    {
      preHandler: deps.requireAuth,
      schema: {
        tags: ['media'],
        summary: '写替代文字',
        operationId: 'updateMediaAlt',
        security: REQUIRE_JWT,
        params: fileParamsSchema,
        body: {
          type: 'object',
          required: ['alt'],
          additionalProperties: false,
          properties: { alt: { type: 'string', maxLength: 1000 } },
        },
        response: { 200: envelope('media', 'MediaView') },
      },
    },
    controller.updateAlt,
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
