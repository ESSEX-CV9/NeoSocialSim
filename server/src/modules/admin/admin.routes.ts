import type { FastifyInstance, FastifyRequest, preHandlerHookHandler } from 'fastify';
import { REQUIRE_ADMIN, ref } from '../../core/openapi/swagger.js';
import { AdminController } from './admin.controller.js';
import type { AdminService } from './admin.service.js';
import type { LoreService } from './lore.service.js';
import type { NpcService } from './npc.service.js';
import { UnauthorizedError } from '../../core/errors/app-error.js';

const TAG = 'admin';

// --- 请求体 / 路径参数 schema（镜像各路由的 TS 泛型形态，供 OpenAPI 文档与运行时校验）---

const adminPostBodySchema = {
  type: 'object',
  required: ['authorId', 'content'],
  additionalProperties: false,
  properties: {
    authorId: { type: 'integer' },
    content: { type: 'string' },
    createdAt: { type: 'integer', description: '世界模拟时间（建历史帖时指定）' },
    replyToId: { type: 'integer' },
    quoteOfId: { type: 'integer' },
    folded: {
      type: 'boolean',
      description: '折叠回复（"被折叠的更多回复"）：不加父帖回复数（那截数字已注水计入）、不进常规回复列表；须与 replyToId 同用',
    },
  },
} as const;

const bulkFollowBodySchema = {
  type: 'object',
  required: ['pairs'],
  additionalProperties: false,
  properties: {
    pairs: {
      type: 'array',
      items: {
        type: 'object',
        required: ['followerId', 'followeeId'],
        additionalProperties: false,
        properties: { followerId: { type: 'integer' }, followeeId: { type: 'integer' } },
      },
    },
  },
} as const;

const updateCountsBodySchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    likeCount: { type: 'integer', minimum: 0 },
    repostCount: { type: 'integer', minimum: 0 },
    replyCount: { type: 'integer', minimum: 0 },
    viewCount: { type: 'integer', minimum: 0 },
  },
} as const;

const setFollowerCountBodySchema = {
  type: 'object',
  required: ['injected'],
  additionalProperties: false,
  properties: { injected: { type: 'integer', minimum: 0, description: '注入粉丝数（绝对值，非增量）' } },
} as const;

const setPasswordBodySchema = {
  type: 'object',
  required: ['password'],
  additionalProperties: false,
  properties: { password: { type: 'string', minLength: 6, description: '新密码（≥6 位，绝对写入）' } },
} as const;

const bulkImportBodySchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    posts: {
      type: 'array',
      items: {
        type: 'object',
        required: ['authorId', 'content'],
        additionalProperties: false,
        properties: {
          authorId: { type: 'integer' },
          content: { type: 'string' },
          createdAt: { type: 'integer' },
          replyToId: { type: 'integer' },
        },
      },
    },
    follows: {
      type: 'array',
      items: {
        type: 'object',
        required: ['followerId', 'followeeId'],
        additionalProperties: false,
        properties: { followerId: { type: 'integer' }, followeeId: { type: 'integer' } },
      },
    },
    counts: {
      type: 'array',
      items: {
        type: 'object',
        required: ['postId'],
        additionalProperties: false,
        properties: {
          postId: { type: 'integer' },
          likeCount: { type: 'integer' },
          repostCount: { type: 'integer' },
          viewCount: { type: 'integer' },
        },
      },
    },
  },
} as const;

const writeLoreBodySchema = {
  type: 'object',
  required: ['content'],
  additionalProperties: false,
  properties: { content: { type: 'string' } },
} as const;

const createTopicBodySchema = {
  type: 'object',
  required: ['title'],
  additionalProperties: false,
  properties: {
    title: { type: 'string' },
    description: { type: 'string' },
    heat: { type: 'number' },
    tags: { type: 'array', items: { type: 'string' } },
  },
} as const;

const createUserBodySchema = {
  type: 'object',
  required: ['handle', 'displayName'],
  additionalProperties: false,
  properties: {
    handle: { type: 'string', description: '虚拟号须拟真（禁止 sim_/bot/npc/序号后缀等暴露虚拟身份的命名）；真人号不限' },
    displayName: { type: 'string' },
    password: { type: 'string', description: '不给则随机生成并在响应返回' },
    isBot: { type: 'boolean', description: '缺省 true=虚拟号（is_bot=1）；false=真人号（is_bot=0，跳过拟真命名限制）' },
  },
} as const;

const loginAsBodySchema = {
  type: 'object',
  required: ['userId'],
  additionalProperties: false,
  properties: { userId: { type: 'integer' } },
} as const;

const fetchModelsBodySchema = {
  type: 'object',
  required: ['source', 'apiKey'],
  additionalProperties: false,
  properties: {
    source: { type: 'string' },
    apiKey: { type: 'string' },
    baseUrl: { type: 'string' },
    // 传 apiKey 打码（含 ...）或空时，按 providerId 用服务端已存的真 key 拉取（同 saveLlmConfig 处理打码 key）。
    providerId: { type: 'string' },
  },
} as const;

const testLlmBodySchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    // 已存供应商按 id 测（key 打码/缺省字段由服务端补齐）；未保存的草稿可直接给 dialect/apiKey/baseUrl
    providerId: { type: 'string' },
    dialect: { type: 'string', enum: ['openai', 'openai-responses', 'anthropic', 'google'] },
    apiKey: { type: 'string' },
    baseUrl: { type: 'string' },
    headers: { type: 'object', additionalProperties: { type: 'string' } },
    model: { type: 'string' },
  },
} as const;

const heartbeatBodySchema = {
  type: 'object',
  required: ['boundWorldId', 'accountCount', 'tickNumber', 'lastFlushedWorldId', 'lastFlushAt'],
  additionalProperties: false,
  properties: {
    boundWorldId: { type: ['string', 'null'] },
    accountCount: { type: 'integer' },
    tickNumber: { type: 'integer' },
    lastFlushedWorldId: { type: ['string', 'null'] },
    lastFlushAt: { type: ['integer', 'null'] },
  },
} as const;

/** 自由形态对象体（NPC 档案 / 话题改 / LLM 配置存——结构随业务演进，此处不锁字段）。 */
const freeformObjectBodySchema = { type: 'object', additionalProperties: true } as const;

const idParamsSchema = { type: 'object', required: ['id'], properties: { id: { type: 'string' } } } as const;
const filenameParamsSchema = {
  type: 'object',
  required: ['filename'],
  properties: { filename: { type: 'string' } },
} as const;
// fastify 通配段，捕获到 req.params['*']，可含子文件夹路径（'世界观/地理.md'）
const loreWildcardParamsSchema = {
  type: 'object',
  required: ['*'],
  properties: { '*': { type: 'string' } },
} as const;
const loreSearchQuerySchema = {
  type: 'object',
  required: ['q'],
  properties: { q: { type: 'string' } },
} as const;
const userIdParamsSchema = {
  type: 'object',
  required: ['userId'],
  properties: { userId: { type: 'string' } },
} as const;
export interface AdminRoutesDeps {
  adminService: AdminService;
  loreService: LoreService;
  npcService: NpcService;
  adminKey: string;
}

export function registerAdminRoutes(app: FastifyInstance, deps: AdminRoutesDeps): void {
  const controller = new AdminController(deps.adminService, deps.loreService, deps.npcService);
  const requireAdmin = makeAdminKeyAuth(deps.adminKey);

  /** admin 路由公共选项：admin-key 鉴权 + admin tag + security。 */
  const admin = (summary: string, operationId: string, extra: Record<string, unknown> = {}) => ({
    preHandler: requireAdmin,
    schema: { tags: [TAG], summary, operationId, security: REQUIRE_ADMIN, ...extra },
  });

  // Posts
  app.post<{ Body: { authorId: number; content: string; createdAt?: number; replyToId?: number; quoteOfId?: number } }>(
    '/api/admin/posts',
    admin('代理发帖（可建历史/回复/引用）', 'createAdminPost', { body: adminPostBodySchema }),
    controller.createPost,
  );
  app.post<{ Body: { pairs: Array<{ followerId: number; followeeId: number }> } }>(
    '/api/admin/follows',
    admin('批量关注', 'bulkFollow', { body: bulkFollowBodySchema }),
    controller.bulkFollow,
  );
  app.post<{ Params: { id: string }; Body: { likeCount?: number; repostCount?: number; replyCount?: number; viewCount?: number } }>(
    '/api/admin/posts/:id/counts',
    admin('计数注水', 'updatePostCounts', { params: idParamsSchema, body: updateCountsBodySchema }),
    controller.updateCounts,
  );
  app.post<{ Params: { id: string }; Body: { injected: number } }>(
    '/api/admin/users/:id/follower-count',
    admin('合成粉丝注入（绝对写入）', 'setFollowerCount', { params: idParamsSchema, body: setFollowerCountBodySchema }),
    controller.setFollowerCount,
  );
  app.post<{ Params: { id: string }; Body: { password: string } }>(
    '/api/admin/users/:id/password',
    admin('改账号密码（绝对写入）', 'setUserPassword', { params: idParamsSchema, body: setPasswordBodySchema }),
    controller.setPassword,
  );
  app.post<{ Body: { posts?: Array<{ authorId: number; content: string; createdAt?: number; replyToId?: number }>; follows?: Array<{ followerId: number; followeeId: number }>; counts?: Array<{ postId: number; likeCount?: number; repostCount?: number; viewCount?: number }> } }>(
    '/api/admin/import',
    admin('批量导入（帖/关注/计数）', 'bulkImport', { body: bulkImportBodySchema }),
    controller.bulkImport,
  );

  // Lore（条目路由用通配 *，支持子文件夹路径；search 为静态段、find-my-way 静态优先于通配）
  app.get('/api/admin/lore', admin('列设定文档', 'listLore'), controller.listLore);
  app.get<{ Querystring: { q: string } }>(
    '/api/admin/lore/search',
    admin('全文搜索设定文档', 'searchLore', { querystring: loreSearchQuerySchema }),
    controller.searchLore,
  );
  app.get<{ Params: { '*': string } }>(
    '/api/admin/lore/*',
    admin('读设定文档', 'readLore', { params: loreWildcardParamsSchema }),
    controller.readLore,
  );
  app.put<{ Params: { '*': string }; Body: { content: string } }>(
    '/api/admin/lore/*',
    admin('写设定文档', 'writeLore', { params: loreWildcardParamsSchema, body: writeLoreBodySchema }),
    controller.writeLore,
  );
  app.delete<{ Params: { '*': string } }>(
    '/api/admin/lore/*',
    admin('删设定文档', 'deleteLore', { params: loreWildcardParamsSchema }),
    controller.deleteLore,
  );

  // NPC profiles
  app.get('/api/admin/npc-profiles', admin('列 NPC 档案', 'listNpcProfiles'), controller.listNpcProfiles);
  app.get<{ Params: { userId: string } }>(
    '/api/admin/npc-profiles/:userId',
    admin('读某账号 NPC 档案', 'getNpcProfile', { params: userIdParamsSchema }),
    controller.getNpcProfile,
  );
  app.put<{ Params: { userId: string }; Body: Record<string, unknown> }>(
    '/api/admin/npc-profiles/:userId',
    admin('写某账号 NPC 档案', 'upsertNpcProfile', { params: userIdParamsSchema, body: freeformObjectBodySchema }),
    controller.upsertNpcProfile,
  );
  app.delete<{ Params: { userId: string } }>(
    '/api/admin/npc-profiles/:userId',
    admin('删某账号 NPC 档案', 'deleteNpcProfile', { params: userIdParamsSchema }),
    controller.deleteNpcProfile,
  );

  // Topics
  app.get('/api/admin/topics', admin('列话题', 'listTopics'), controller.listTopics);
  app.post<{ Body: { title: string; description?: string; heat?: number; tags?: string[] } }>(
    '/api/admin/topics',
    admin('建话题', 'createTopic', { body: createTopicBodySchema }),
    controller.createTopic,
  );
  app.patch<{ Params: { id: string }; Body: Record<string, unknown> }>(
    '/api/admin/topics/:id',
    admin('改话题', 'updateTopic', { params: idParamsSchema, body: freeformObjectBodySchema }),
    controller.updateTopic,
  );
  app.delete<{ Params: { id: string } }>(
    '/api/admin/topics/:id',
    admin('删话题', 'deleteTopic', { params: idParamsSchema }),
    controller.deleteTopic,
  );

  // Users
  app.get(
    '/api/admin/users',
    admin('列账号', 'listAdminUsers', {
      response: {
        200: {
          type: 'object',
          additionalProperties: true,
          properties: {
            users: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: true,
                properties: {
                  id: { type: 'integer' },
                  handle: { type: 'string' },
                  displayName: { type: 'string' },
                  isBot: { type: 'boolean' },
                },
              },
            },
          },
        },
      },
    }),
    controller.listUsers,
  );
  app.get(
    '/api/admin/stats',
    admin('世界数据统计（账号/帖量/互动/话题/活跃度聚合）', 'getWorldStats', {
      response: { 200: { type: 'object', additionalProperties: true } },
    }),
    controller.getStats,
  );
  app.get<{ Querystring: { limit?: number; beforeId?: number; type?: 'image' | 'video'; ownerId?: number } }>(
    '/api/admin/media',
    admin('世界级媒体列表（带所有者，beforeId 游标）', 'listWorldMedia', {
      querystring: {
        type: 'object',
        properties: {
          limit: { type: 'integer' },
          beforeId: { type: 'integer' },
          type: { type: 'string', enum: ['image', 'video'] },
          ownerId: { type: 'integer' },
        },
      },
      response: { 200: { type: 'object', additionalProperties: true } },
    }),
    controller.listMedia,
  );
  app.get(
    '/api/admin/graph',
    admin('社交图谱（账号节点 + 关注边 + 互动密度）', 'getSocialGraph', {
      response: { 200: { type: 'object', additionalProperties: true } },
    }),
    controller.getGraph,
  );
  app.post<{ Body: { handle: string; displayName: string; password?: string; isBot?: boolean } }>(
    '/api/admin/users',
    admin('代理建号（缺省 is_bot=1；isBot:false 建真人号）', 'createAdminUser', {
      body: createUserBodySchema,
      response: {
        201: {
          type: 'object',
          additionalProperties: true,
          properties: {
            id: { type: 'integer' },
            handle: { type: 'string' },
            displayName: { type: 'string' },
            password: { type: 'string', description: '若请求未给 password，此处返回随机生成值' },
          },
        },
      },
    }),
    controller.createUser,
  );

  // Login-as: 凭 admin key 为某账号换一张登录票，供模拟器驱动（不存明文密码）
  app.post<{ Body: { userId: number } }>(
    '/api/admin/login-as',
    admin('代登录票据（供模拟器驱动）', 'loginAs', {
      body: loginAsBodySchema,
      response: {
        200: {
          type: 'object',
          additionalProperties: true,
          properties: {
            token: { type: 'string' },
            userId: { type: 'integer' },
            handle: { type: 'string' },
            displayName: { type: 'string' },
          },
        },
      },
    }),
    controller.loginAs,
  );

  // LLM config
  app.get('/api/admin/llm-config', admin('读 LLM 配置', 'getLlmConfig'), controller.getLlmConfig);
  app.put<{ Body: Record<string, unknown> }>(
    '/api/admin/llm-config',
    admin('存 LLM 配置', 'saveLlmConfig', { body: freeformObjectBodySchema }),
    controller.saveLlmConfig,
  );
  app.post<{ Body: { source: string; apiKey: string; baseUrl?: string } }>(
    '/api/admin/llm-config/fetch-models',
    admin('拉模型列表', 'fetchLlmModels', { body: fetchModelsBodySchema }),
    controller.fetchModels,
  );
  app.post<{ Body: { providerId?: string; dialect?: string; apiKey?: string; baseUrl?: string; headers?: Record<string, string>; model?: string } }>(
    '/api/admin/llm-config/test',
    admin('测试连接（按协议真发一个最小请求）', 'testLlmConnection', { body: testLlmBodySchema }),
    controller.testLlm,
  );
  // LLM 资费表 / 世界级策略 / 用量（供 studio 的 LLM 面板；编辑器仍用自己后端的同名路由）
  app.get('/api/admin/llm-prices', admin('内置资费表', 'getLlmPrices'), controller.getLlmPrices);
  app.get('/api/admin/llm-policy', admin('读活动世界 LLM 策略覆盖', 'getLlmPolicy'), controller.getLlmPolicy);
  app.put<{ Body: Record<string, unknown> }>(
    '/api/admin/llm-policy',
    admin('存活动世界 LLM 策略覆盖', 'saveLlmPolicy', { body: freeformObjectBodySchema }),
    controller.saveLlmPolicy,
  );
  app.get<{ Querystring: { days?: string; world?: string } }>(
    '/api/admin/llm-usage',
    admin('LLM 用量聚合（近 N 日）', 'getLlmUsage'),
    controller.getLlmUsage,
  );
  app.get<{ Querystring: { providerId?: string; sinceMs?: string } }>(
    '/api/admin/llm-usage/since',
    admin('LLM 用量按模型（自某时刻）', 'getLlmUsageSince'),
    controller.getLlmUsageSince,
  );


  // Simulator status (no auth — editor polls GET, simulator posts heartbeat; localhost infra)
  app.get(
    '/api/simulator/status',
    {
      schema: {
        tags: ['simulator'],
        summary: '模拟器状态（编辑器轮询）',
        operationId: 'getSimulatorStatus',
        response: { 200: ref('SimulatorStatus') },
      },
    },
    controller.simulatorStatus,
  );
  app.post<{ Body: { boundWorldId: string | null; accountCount: number; tickNumber: number; lastFlushedWorldId: string | null; lastFlushAt: number | null } }>(
    '/api/simulator/heartbeat',
    {
      schema: {
        tags: ['simulator'],
        summary: '模拟器上报心跳（每 loop）',
        operationId: 'postSimulatorHeartbeat',
        body: heartbeatBodySchema,
        response: { 200: { type: 'object', additionalProperties: true } },
      },
    },
    controller.simulatorHeartbeat,
  );
}

function makeAdminKeyAuth(adminKey: string): preHandlerHookHandler {
  return async function requireAdminKey(req: FastifyRequest) {
    const auth = req.headers.authorization;
    if (!auth || !auth.startsWith('Bearer ')) {
      throw new UnauthorizedError('Missing admin authorization');
    }
    const token = auth.slice(7);
    if (token !== adminKey) {
      throw new UnauthorizedError('Invalid admin key');
    }
  };
}
