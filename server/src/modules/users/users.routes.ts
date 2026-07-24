import type { UpdateProfileRequest } from '@socialsim/shared';
import type { FastifyInstance, preHandlerHookHandler } from 'fastify';
import { OPTIONAL_JWT, REQUIRE_JWT, envelope, pageOf, ref } from '../../core/openapi/swagger.js';
import { UsersController } from './users.controller.js';
import type { UsersService } from './users.service.js';

const pageQuerySchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    cursor: { type: 'string' },
    limit: { type: 'integer', minimum: 1, maximum: 50 },
  },
} as const;

const updateProfileBodySchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    displayName: { type: 'string', maxLength: 50 },
    bio: { type: 'string', maxLength: 500 },
    avatarMediaId: { type: ['integer', 'null'] },
    bannerMediaId: { type: ['integer', 'null'] },
    verified: { type: 'string', enum: ['none', 'personal', 'org'] },
    verifiedAt: { type: 'integer' },
    website: { type: ['string', 'null'], maxLength: 200 },
    location: { type: ['string', 'null'], maxLength: 50 },
    birthDate: { type: ['string', 'null'], maxLength: 10 },
    profession: { type: ['string', 'null'], maxLength: 50 },
    // 自定义粉丝数（合成注入，显示=真实关注+此值）：本地单机模拟器给玩家开放塑造世界形象。
    injectedFollowerCount: { type: 'integer', minimum: 0 },
  },
} as const;

export interface UsersRoutesDeps {
  usersService: UsersService;
  requireAuth: preHandlerHookHandler;
  optionalAuth: preHandlerHookHandler;
}

export function registerUsersRoutes(app: FastifyInstance, deps: UsersRoutesDeps): void {
  const controller = new UsersController(deps.usersService);

  // 列全部账号（公开、游标分页、不含 isBot）；供时间轴列全部轨道（含从未发帖者）。
  app.get<{ Querystring: { cursor?: string; limit?: number } }>(
    '/api/users',
    {
      schema: {
        tags: ['users'],
        summary: '列全部账号（公开，游标分页）',
        operationId: 'listUsers',
        querystring: pageQuerySchema,
        response: { 200: pageOf('UserSummary') },
      },
    },
    controller.list,
  );
  app.get(
    '/api/users/suggested',
    {
      preHandler: deps.optionalAuth,
      schema: {
        tags: ['users'],
        summary: '推荐关注',
        operationId: 'listSuggestedUsers',
        security: OPTIONAL_JWT,
        response: {
          200: {
            type: 'object',
            additionalProperties: true,
            properties: { users: { type: 'array', items: ref('UserSummary') } },
          },
        },
      },
    },
    controller.suggested,
  );
  // 取当前登录用户（静态段优先于 :handle，故 handle="me" 不会误伤）。GET 版此前缺失，
  // 编辑器「进去玩」交接的 /api/users/me 落到 :handle 查无此人 404、落地即未登录——本路由补齐。
  app.get(
    '/api/users/me',
    {
      preHandler: deps.requireAuth,
      schema: {
        tags: ['users'],
        summary: '取当前登录用户资料',
        operationId: 'getMyProfile',
        security: REQUIRE_JWT,
        response: { 200: envelope('user', 'UserProfile') },
      },
    },
    controller.me,
  );
  app.get<{ Params: { handle: string } }>(
    '/api/users/:handle',
    {
      preHandler: deps.optionalAuth,
      schema: {
        tags: ['users'],
        summary: '账号资料',
        operationId: 'getUserProfile',
        security: OPTIONAL_JWT,
        response: { 200: envelope('user', 'UserProfile') },
      },
    },
    controller.getByHandle,
  );
  app.patch<{ Body: UpdateProfileRequest }>(
    '/api/users/me',
    {
      preHandler: deps.requireAuth,
      schema: {
        tags: ['users'],
        summary: '改本人资料',
        operationId: 'updateMyProfile',
        security: REQUIRE_JWT,
        body: updateProfileBodySchema,
        response: { 200: envelope('user', 'UserProfile') },
      },
    },
    controller.updateMe,
  );
}
