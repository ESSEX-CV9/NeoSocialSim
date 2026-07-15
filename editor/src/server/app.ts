import path from 'node:path';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import fastifySwagger from '@fastify/swagger';
import fastifySwaggerUi from '@fastify/swagger-ui';
import Fastify, { type FastifyInstance, type FastifyReply } from 'fastify';
import type { StoredSimTraceEvent, VariableCard, CharacterVariablesFile, NarrativeEvent, ConcernEntry, AmbientAnchorDef, AmbientNameListsFile, ScheduledPost, AuraConfig, PlayerProfile } from '@socialsim/shared';
import { readLlmPolicy, writeLlmPolicy } from './llm-policy-files.js';
import { readAgentPrompts, writeAgentPrompts, type AgentPromptLayer } from './agent-prompts-files.js';
import { aggregateTimeline } from './timeline-aggregator.js';
import { TraceReader } from './trace-reader.js';
import { TraceSseHub } from './trace-sse.js';
import { NpcStateReader } from './npc-state-reader.js';
import { readNarrative, writeNarrative } from './narrative-files.js';
import { readConcerns, writeConcerns } from './concern-files.js';
import { readGmFile, writeGmFile } from './gm-files.js';
import { readAuraFile, writeAuraFile } from './aura-files.js';
import { readPlayerFile, writePlayerFile, listPlayerHandles } from './player-files.js';
import { readScheduled, writeScheduled } from './scheduled-files.js';
import { readFactions, writeFactions, type FactionRivals } from './faction-files.js';
import { readTuning, writeTuning } from './tuning-files.js';
import { UsageReader } from './usage-reader.js';
import { readAmbientAnchors, readAmbientNameLists, readAmbientRoster, writeAmbientAnchors, writeAmbientNameLists } from './ambient-files.js';
import { listTopicDossiers, writeTopicDossier, deleteTopicDossier } from './topic-files.js';
import {
  readPools,
  saveEntry,
  deleteEntry,
  type PoolLayer,
  type PoolScope,
} from './pool-files.js';
import { readRelations, writeRelation } from './persona-files.js';
import {
  readVariables,
  writeWorldVariable,
  deleteWorldVariable,
  writeVariablesExtra,
  readAllNpcVariables,
  readNpcVariables,
  writeNpcVariables,
} from './variable-files.js';
import { readNpcDoc, writeNpcDoc, readNpcFewshot, writeNpcFewshot, readNpcMacros, writeNpcMacros, isNpcDoc } from './npc-rp-files.js';

/** 编辑器后端：renderer 的唯一数据源，聚合/代理社交站 admin API，承载布局存档等编辑器配置。
 *  基础设施配置（端口/社交站地址/数据根目录）经 env，与具体世界无关。 */
export const PORT = Number(process.env.EDITOR_BACKEND_PORT ?? 5176);
export const SOCIAL_API = (process.env.SOCIALSIM_API_URL ?? 'http://127.0.0.1:3000').replace(/\/$/, '');
export const DATA_DIR = process.env.SOCIALSIM_DATA_DIR ?? path.resolve(__dirname, '..', '..', '..', 'data');
/** 模拟器本地控制接口地址（基础设施配置）：内容池预览代理到这里。 */
export const SIM_CONTROL = (process.env.SOCIALSIM_CONTROL_URL ?? 'http://127.0.0.1:5177').replace(/\/$/, '');
/** 社交站 admin key（与社交站同源，基础设施配置）：代理建号 / 写 NPC 档案等 admin 端点时携带。 */
export const ADMIN_KEY = process.env.SOCIALSIM_ADMIN_KEY ?? 'dev-admin-key';
/** 社交站【前端】地址（玩家浏览器打开的网页；非 API :3000）：真人「进去玩」拼登录 URL 用。
 *  用 localhost（Vite 绑 IPv6 localhost，见 CLAUDE.md 环境注意）。 */
export const WEB_URL = (process.env.SOCIALSIM_WEB_URL ?? 'http://localhost:5173').replace(/\/$/, '');

/** 携带 admin key 调社交站 admin 端点。返回 { status, json }，社交站不可达回 502。 */
async function adminFetch(
  socialPath: string,
  init: { method: 'GET' | 'POST' | 'PUT' | 'DELETE'; body?: unknown },
  reply: FastifyReply,
): Promise<unknown> {
  try {
    const res = await fetch(`${SOCIAL_API}${socialPath}`, {
      method: init.method,
      // 仅在有 body 时带 Content-Type：无 body 的 DELETE 若带 application/json，社交站 fastify 会以
      // FST_ERR_CTP_EMPTY_JSON_BODY 返 400（修前 npc-profiles DELETE 同样隐患）。
      headers: {
        Authorization: `Bearer ${ADMIN_KEY}`,
        ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });
    reply.status(res.status);
    if (res.status === 204) return null;
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  } catch {
    reply.status(502);
    return { error: 'social server unreachable' };
  }
}

/** 凭 admin key 为某账号换一张登录票（不存明文密码），供以该账号身份改资料 / 操作媒体。 */
async function loginAsToken(userId: number): Promise<string | null> {
  try {
    const res = await fetch(`${SOCIAL_API}/api/admin/login-as`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${ADMIN_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId }),
    });
    if (!res.ok) return null;
    const d = (await res.json()) as { token?: string };
    return d.token ?? null;
  } catch {
    return null;
  }
}

/** 以某账号身份（login-as 票据）调社交站 JWT 端点。返回 json，回填状态码；票据/社交站不可达回 502。 */
async function userFetch(
  userId: number,
  socialPath: string,
  init: { method: 'GET' | 'POST' | 'PATCH'; body?: unknown },
  reply: FastifyReply,
): Promise<unknown> {
  const token = await loginAsToken(userId);
  if (!token) {
    reply.status(502);
    return { error: 'login-as failed' };
  }
  try {
    const res = await fetch(`${SOCIAL_API}${socialPath}`, {
      method: init.method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    });
    reply.status(res.status);
    if (res.status === 204) return null;
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  } catch {
    reply.status(502);
    return { error: 'social server unreachable' };
  }
}

interface LayoutsDoc {
  saved: Array<{ name: string; layout: unknown }>;
  last: unknown | null;
  /** 每个预设的自定义版本（按预设 id），使对预设的修改跨切换保留。 */
  presets?: Record<string, unknown>;
  /** 上次活动布局（{kind:'preset',id} | {kind:'saved',name}），供重开恢复到正确的槽。 */
  lastActive?: unknown | null;
  /** 旧字段，仅保留供迁移读取。 */
  lastPresetId?: string | null;
}

/** 在路由注册前 await：挂 OpenAPI 文档生成器与 /docs UI（编辑器后端自己的契约面，无鉴权、localhost）。 */
async function registerEditorSwagger(app: FastifyInstance): Promise<void> {
  await app.register(fastifySwagger, {
    openapi: {
      openapi: '3.1.0',
      info: {
        title: 'NewSocialSim 编辑器后端 API',
        description:
          'Electron 世界编辑器的本地后端（:5176），renderer 的唯一数据源。多为社交站 admin API 的代理，' +
          '另含布局存档与决策轨迹（只读 per-world sim-trace.db）接入。无鉴权——仅 localhost、随编辑器进程。',
        version: '0.1.0',
      },
      servers: [{ url: `http://127.0.0.1:${PORT}`, description: '编辑器后端（本地）' }],
      tags: [
        { name: 'world', description: '活动世界与时钟（代理社交站）' },
        { name: 'simulator', description: '模拟器状态（代理社交站）' },
        { name: 'timeline', description: '时间轴取数（代理社交站全站流 / 账号帖流 / 互动）' },
        { name: 'layouts', description: '编辑器布局存档（随活动世界文件夹）' },
        { name: 'trace', description: '决策轨迹：只读 sim-trace.db + SSE 推流' },
        { name: 'pools', description: '内容池：读写世界文件夹三层池文件 + 预览（代理模拟器活引擎）' },
        { name: 'npc', description: 'NPC 设计器：建号 + 读写 NPC 档案（代理社交站 admin，带 key）' },
        { name: 'players', description: '真人玩家账号台：列/建真人号 + 免密登录票（代理社交站 admin）' },
        { name: 'lore', description: '设定文档：读写活动世界 lore/*.md（代理社交站 admin，带 key）' },
        { name: 'meta', description: '健康检查' },
      ],
    },
  });
  await app.register(fastifySwaggerUi, {
    routePrefix: '/docs',
    uiConfig: { docExpansion: 'list', deepLinking: true },
  });
  app.get('/openapi.json', { schema: { hide: true } }, () => app.swagger());
}

/** 把 query 参数原样透传到社交站对应端点并回填状态码。 */
async function proxyGet(
  socialPath: string,
  query: Record<string, unknown>,
  keys: readonly string[],
  reply: FastifyReply,
): Promise<unknown> {
  const u = new URL(`${SOCIAL_API}${socialPath}`);
  for (const k of keys) {
    const v = query[k];
    if (v != null) u.searchParams.set(k, String(v));
  }
  try {
    const res = await fetch(u);
    reply.status(res.status);
    return await res.json();
  } catch {
    reply.status(502);
    return { error: 'social server unreachable' };
  }
}

async function activeWorldId(): Promise<string | null> {
  try {
    const res = await fetch(`${SOCIAL_API}/api/admin/worlds/active`);
    if (!res.ok) return null;
    const w = (await res.json()) as { meta?: { id?: string } };
    return w.meta?.id ?? null;
  } catch {
    return null;
  }
}

function layoutsFile(worldId: string): string {
  return path.join(DATA_DIR, 'worlds', worldId, 'editor-layouts.json');
}

/**
 * 读该世界布局存档（BOM 容错）。**区分两种"读不到"**：
 * - 文件不存在（ENOENT）→ 返回空 doc（正常新建场景）。
 * - 文件存在但读/解析失败（如并发写到一半被读到半截）→ **抛错**，让调用方中止本次写，
 *   绝不返回空 doc 把好数据覆盖成空（这是 #3 被并发冲空的真凶）。
 */
async function readLayouts(worldId: string): Promise<LayoutsDoc> {
  let raw: string;
  try {
    raw = (await readFile(layoutsFile(worldId), 'utf-8')).replace(/^﻿/, '');
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return { saved: [], last: null, presets: {}, lastActive: null, lastPresetId: null };
    }
    throw err; // 其它读错误：上抛、不冲数据
  }
  const doc = JSON.parse(raw) as Partial<LayoutsDoc>; // 解析失败上抛（半截文件）→ 中止写
  return {
    saved: Array.isArray(doc.saved) ? doc.saved : [],
    last: doc.last ?? null,
    presets: doc.presets && typeof doc.presets === 'object' ? doc.presets : {},
    lastActive: doc.lastActive ?? null,
    lastPresetId: doc.lastPresetId ?? null,
  };
}

/** 原子写：先写 .tmp 再 rename 覆盖（同目录 rename 原子）。读者永远看到完整旧/新文件，杜绝半截读。 */
async function writeLayouts(worldId: string, doc: LayoutsDoc): Promise<void> {
  const file = layoutsFile(worldId);
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  await writeFile(tmp, JSON.stringify(doc, null, 2), 'utf-8'); // 无 BOM（给 Node 读的 JSON）
  await rename(tmp, file);
}

/**
 * 串行化所有布局 read-modify-write：单进程一条 Promise 链，保证一个端点的"读→改→写"整段完成后
 * 下一个才开始。消除并发交错导致的 lost update 与冲空。GET 只读、配合原子写无需入锁。
 */
let layoutsChain: Promise<unknown> = Promise.resolve();
function lockLayouts<T>(fn: () => Promise<T>): Promise<T> {
  const run = layoutsChain.then(fn, fn);
  layoutsChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

/** 组装编辑器后端 app（不监听）。swagger 须在路由前 await 注册。 */
export async function buildEditorApp(): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });

  // 错误响应体归一：社交站返回 `{error:{code,message}}`，但 renderer 各面板按 `{error:string}` 读取并直接
  // 渲染——对象作为 React child 会崩（React #31）。在此单点把错误的 error 拍平成字符串，所有路由（代理+自有）一致。
  app.addHook('preSerialization', async (_req, reply, payload: unknown) => {
    if (reply.statusCode >= 400 && payload && typeof payload === 'object') {
      const e = (payload as { error?: unknown }).error;
      if (e && typeof e === 'object') {
        const msg = (e as { message?: unknown }).message;
        return { ...(payload as Record<string, unknown>), error: typeof msg === 'string' ? msg : JSON.stringify(e) };
      }
    }
    return payload;
  });

  // 本地图片上传走 octet-stream 原始字节（renderer 读文件后 POST 裸 bytes，后端转成 multipart 发社交站）。
  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));

  // 本地 renderer（electron file:// 或 vite dev server）跨源访问，放行 localhost。
  app.addHook('onRequest', async (req, reply) => {
    reply.header('Access-Control-Allow-Origin', '*');
    reply.header('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
    reply.header('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    if (req.method === 'OPTIONS') reply.send();
  });

  await registerEditorSwagger(app);

  app.get('/health', { schema: { tags: ['meta'], summary: '健康检查', operationId: 'health' } }, async () => ({
    ok: true,
  }));

  app.get(
    '/api/worlds/active',
    { schema: { tags: ['world'], summary: '活动世界（代理社交站）', operationId: 'getActiveWorld' } },
    async (_req, reply) => {
      try {
        const res = await fetch(`${SOCIAL_API}/api/admin/worlds/active`);
        if (!res.ok) {
          reply.status(res.status);
          return { error: `social API ${res.status}` };
        }
        return await res.json();
      } catch {
        reply.status(502);
        return { error: 'social server unreachable' };
      }
    },
  );

  // 世界列表 / 创建 / 激活（代理社交站 admin）——供顶栏世界菜单与「创建世界」入口。
  app.get(
    '/api/worlds',
    { schema: { tags: ['world'], summary: '列世界（代理 admin）', operationId: 'listWorlds' } },
    (_req, reply) => adminFetch('/api/admin/worlds', { method: 'GET' }, reply),
  );
  app.post<{ Body: unknown }>(
    '/api/worlds',
    { schema: { tags: ['world'], summary: '创建世界（代理 admin）', operationId: 'createWorld' } },
    (req, reply) => adminFetch('/api/admin/worlds', { method: 'POST', body: req.body ?? {} }, reply),
  );
  app.post<{ Params: { id: string } }>(
    '/api/worlds/:id/activate',
    { schema: { tags: ['world'], summary: '激活世界（代理 admin）', operationId: 'activateWorld' } },
    (req, reply) => adminFetch(`/api/admin/worlds/${encodeURIComponent(req.params.id)}/activate`, { method: 'POST' }, reply),
  );
  app.delete<{ Params: { id: string } }>(
    '/api/worlds/:id',
    { schema: { tags: ['world'], summary: '删除世界（代理 admin；仅限非活动世界，删整个世界文件夹）', operationId: 'deleteWorld' } },
    (req, reply) => adminFetch(`/api/admin/worlds/${encodeURIComponent(req.params.id)}`, { method: 'DELETE' }, reply),
  );

  app.get(
    '/api/simulator/status',
    { schema: { tags: ['simulator'], summary: '模拟器状态（代理社交站）', operationId: 'getSimulatorStatus' } },
    async (_req, reply) => {
      try {
        const res = await fetch(`${SOCIAL_API}/api/simulator/status`);
        reply.status(res.status);
        return await res.json();
      } catch {
        reply.status(502);
        return { error: 'social server unreachable' };
      }
    },
  );

  // 列全部账号：转发社交站公开列账号端点，供时间轴列全部轨道（含从未发帖者）。
  app.get<{ Querystring: { cursor?: string; limit?: string } }>(
    '/api/users',
    { schema: { tags: ['timeline'], summary: '列全部账号（代理）', operationId: 'listUsers' } },
    (req, reply) => proxyGet('/api/users', req.query, ['cursor', 'limit'], reply),
  );

  // 单帖：按 id 取一条帖（供检视器展示回复/引用块的原帖内容）。
  app.get<{ Params: { id: string } }>(
    '/api/posts/:id',
    { schema: { tags: ['timeline'], summary: '按 id 取单帖（代理）', operationId: 'getPost' } },
    async (req, reply) => {
      try {
        const res = await fetch(`${SOCIAL_API}/api/posts/${encodeURIComponent(req.params.id)}`);
        reply.status(res.status);
        return await res.json();
      } catch {
        reply.status(502);
        return { error: 'social server unreachable' };
      }
    },
  );

  // 账号资料：转发社交站按 handle 取单账号（供时间轴显示昵称）。
  app.get<{ Params: { handle: string } }>(
    '/api/users/:handle',
    { schema: { tags: ['timeline'], summary: '账号资料（代理）', operationId: 'getUser' } },
    async (req, reply) => {
      try {
        const res = await fetch(`${SOCIAL_API}/api/users/${encodeURIComponent(req.params.handle)}`);
        reply.status(res.status);
        return await res.json();
      } catch {
        reply.status(502);
        return { error: 'social server unreachable' };
      }
    },
  );

  // 全站时间流：时间轴块的主数据源（纯读 world.db、与模拟器无关）。from/to 供时间跳转（T.2）。
  app.get<{ Querystring: { cursor?: string; limit?: string; from?: string; to?: string } }>(
    '/api/timeline/global',
    { schema: { tags: ['timeline'], summary: '全站流（时间轴主轴，代理）', operationId: 'getGlobalTimeline' } },
    (req, reply) => proxyGet('/api/timeline/global', req.query, ['cursor', 'limit', 'from', 'to'], reply),
  );

  // 时间轴聚合（T.3）：renderer 的单一取数接口——合并 roster + 顶层帖 + 各账号回复/互动。
  app.get<{
    Querystring: { cursor?: string; limit?: string; from?: string; to?: string; accounts?: string; axisOnly?: string };
  }>(
    '/api/timeline',
    { schema: { tags: ['timeline'], summary: '时间轴聚合（roster + 帖 + 回复 + 互动）', operationId: 'getTimeline' } },
    async (req, reply) => {
      const num = (v: string | undefined): number | undefined => {
        if (v == null || v === '') return undefined;
        const n = Number(v);
        return Number.isFinite(n) ? n : undefined;
      };
      try {
        const result = await aggregateTimeline(SOCIAL_API, {
          cursor: req.query.cursor,
          limit: num(req.query.limit),
          from: num(req.query.from),
          to: num(req.query.to),
          accounts: req.query.accounts ? req.query.accounts.split(',').filter(Boolean) : undefined,
          axisOnly: req.query.axisOnly === '1',
        });
        // 清单⑩：随聚合带上长尾氛围号名单（人口册 anchor=false），前端默认隐藏其轨道与块。
        let longTailHandles: string[] = [];
        try {
          const wid = await activeWorldId();
          if (wid) {
            const roster = await readAmbientRoster(DATA_DIR, wid);
            longTailHandles = roster.entries.filter((e) => !e.anchor).map((e) => e.handle);
          }
        } catch {
          /* 名册读取失败不影响时间轴本体 */
        }
        return { ...result, longTailHandles };
      } catch {
        reply.status(502);
        return { error: 'social server unreachable' };
      }
    },
  );

  // 账号互动事件流：赞/转/关注（带时间），供时间轴互动块。
  app.get<{ Params: { handle: string }; Querystring: { cursor?: string; limit?: string } }>(
    '/api/users/:handle/interactions',
    { schema: { tags: ['timeline'], summary: '账号互动事件流（代理）', operationId: 'getUserInteractions' } },
    (req, reply) =>
      proxyGet(
        `/api/users/${encodeURIComponent(req.params.handle)}/interactions`,
        req.query,
        ['cursor', 'limit'],
        reply,
      ),
  );

  // 账号时间线：本人帖 + 转发，供时间轴取转发块。
  app.get<{ Params: { handle: string }; Querystring: { cursor?: string; limit?: string } }>(
    '/api/users/:handle/timeline',
    { schema: { tags: ['timeline'], summary: '账号主页流（代理）', operationId: 'getUserTimeline' } },
    (req, reply) =>
      proxyGet(`/api/users/${encodeURIComponent(req.params.handle)}/timeline`, req.query, ['cursor', 'limit'], reply),
  );

  // 账号帖子/回复：时间轴块来源（真相源）。
  app.get<{ Params: { handle: string }; Querystring: { type?: string; cursor?: string; limit?: string } }>(
    '/api/users/:handle/posts',
    { schema: { tags: ['timeline'], summary: '账号帖/回复（代理）', operationId: 'getUserPosts' } },
    (req, reply) =>
      proxyGet(
        `/api/users/${encodeURIComponent(req.params.handle)}/posts`,
        req.query,
        ['type', 'cursor', 'limit'],
        reply,
      ),
  );

  // 时钟控制：转发到社交站（pause / resume / setScale / setTime）。
  app.post(
    '/api/worlds/clock',
    { schema: { tags: ['world'], summary: '时钟控制（代理）', operationId: 'controlClock' } },
    async (req, reply) => {
      try {
        const res = await fetch(`${SOCIAL_API}/api/admin/worlds/clock`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(req.body ?? {}),
        });
        reply.status(res.status);
        return await res.json();
      } catch {
        reply.status(502);
        return { error: 'social server unreachable' };
      }
    },
  );

  // --- 编辑器布局：跟随活动世界，落该世界文件夹的 editor-layouts.json（编辑器 UI 配置，不进 world.db） ---
  // 后端是权威源：每个变更端点都 read-modify-write **单个字段**，绝不让前端用本地副本整体覆盖——
  // 否则前端 doc 未加载好/为空时的一次写会冲掉其它字段（命名布局/预设自定义），且形成"读空→写空"死循环。

  app.get(
    '/api/layouts',
    { schema: { tags: ['layouts'], summary: '读当前世界编辑器布局', operationId: 'getLayouts' } },
    async (_req, reply) => {
      const id = await activeWorldId();
      if (!id) {
        reply.status(502);
        return { error: 'no active world' };
      }
      // 只读展示：读/解析失败也别 500 进重试死循环，退回空 doc（原子写下基本不会发生）。
      try {
        return await readLayouts(id);
      } catch {
        return { saved: [], last: null, presets: {}, lastActive: null, lastPresetId: null };
      }
    },
  );

  /** 活动世界卫兵：没有活动世界回 409、社交站不可达回 502，**就地发送响应**。
   *  必须在这里真的 send——此前只设状态不发送，调用方 `return reply` 让 Fastify 以为响应已自行处理，
   *  请求永远挂起；面板的轮询会不断累积挂死请求、吃满浏览器对本主机的连接池，拖死后续一切请求
   *  （打包版"零世界"首跑全暴露：总览卡加载、建世界卡创建中）。 */
  async function requireWorld(reply: FastifyReply): Promise<string | null> {
    try {
      const res = await fetch(`${SOCIAL_API}/api/admin/worlds/active`);
      if (res.ok) {
        const w = (await res.json()) as { meta?: { id?: string } };
        if (w.meta?.id) return w.meta.id;
      } else if (res.status !== 409 && res.status !== 404) {
        void reply.status(502).send({ error: `social API ${res.status}` });
        return null;
      }
      void reply.status(409).send({ error: 'no active world' });
      return null;
    } catch {
      void reply.status(502).send({ error: 'social server unreachable' });
      return null;
    }
  }

  // 合并写一条命名布局（按 name 替换或追加）——不触碰 presets/last/其它命名布局。
  app.put<{ Body: { name?: string; layout?: unknown } }>(
    '/api/layouts/saved',
    { schema: { tags: ['layouts'], summary: '保存/更新一条命名布局（合并）', operationId: 'saveNamedLayout' } },
    async (req, reply) => {
      const id = await requireWorld(reply);
      if (!id) return reply;
      const name = req.body?.name;
      if (typeof name !== 'string' || !name.trim()) {
        reply.status(400);
        return { error: 'bad name' };
      }
      try {
        return await lockLayouts(async () => {
          const doc = await readLayouts(id);
          doc.saved = [...doc.saved.filter((s) => s.name !== name), { name, layout: req.body!.layout }];
          await writeLayouts(id, doc);
          return { ok: true, saved: doc.saved.map((s) => s.name) };
        });
      } catch (e) {
        reply.status(500);
        return { error: String(e) }; // 读到半截/读错 → 中止写、不冲数据
      }
    },
  );

  // 删除一条命名布局——不触碰其它字段。
  app.delete<{ Body: { name?: string } }>(
    '/api/layouts/saved',
    { schema: { tags: ['layouts'], summary: '删除一条命名布局（合并）', operationId: 'deleteNamedLayout' } },
    async (req, reply) => {
      const id = await requireWorld(reply);
      if (!id) return reply;
      const name = req.body?.name;
      if (typeof name !== 'string') {
        reply.status(400);
        return { error: 'bad name' };
      }
      try {
        return await lockLayouts(async () => {
          const doc = await readLayouts(id);
          doc.saved = doc.saved.filter((s) => s.name !== name);
          await writeLayouts(id, doc);
          return { ok: true, saved: doc.saved.map((s) => s.name) };
        });
      } catch (e) {
        reply.status(500);
        return { error: String(e) };
      }
    },
  );

  // 合并写某预设的自定义版本——不触碰 saved/last/其它预设。
  app.put<{ Body: { id?: string; layout?: unknown } }>(
    '/api/layouts/preset',
    { schema: { tags: ['layouts'], summary: '保存某预设的自定义布局（合并）', operationId: 'savePresetLayout' } },
    async (req, reply) => {
      const id = await requireWorld(reply);
      if (!id) return reply;
      const presetId = req.body?.id;
      if (typeof presetId !== 'string' || !presetId) {
        reply.status(400);
        return { error: 'bad preset id' };
      }
      try {
        return await lockLayouts(async () => {
          const doc = await readLayouts(id);
          doc.presets = { ...doc.presets, [presetId]: req.body!.layout };
          await writeLayouts(id, doc);
          return { ok: true };
        });
      } catch (e) {
        reply.status(500);
        return { error: String(e) };
      }
    },
  );

  // 合并写 last + lastActive（"重启恢复哪个布局" = 恢复 last）——不触碰 saved/presets。
  app.put<{ Body: { last?: unknown; lastActive?: unknown } }>(
    '/api/layouts/last',
    { schema: { tags: ['layouts'], summary: '保存当前(last)布局与活动布局描述（合并）', operationId: 'saveLastLayout' } },
    async (req, reply) => {
      const id = await requireWorld(reply);
      if (!id) return reply;
      try {
        return await lockLayouts(async () => {
          const doc = await readLayouts(id);
          doc.last = req.body?.last ?? null;
          doc.lastActive = req.body?.lastActive ?? null;
          await writeLayouts(id, doc);
          return { ok: true };
        });
      } catch (e) {
        reply.status(500);
        return { error: String(e) };
      }
    },
  );

  // --- 决策轨迹：只读 per-world sim-trace.db（模拟器独占写、编辑器后端只读），供时间轴渲染 ---

  const traceReader = new TraceReader(DATA_DIR);
  const traceSse = new TraceSseHub();

  /** 按 sim_time 区间查活动世界的轨迹事件；世界没跑过模拟器返回空集。 */
  app.get<{
    Querystring: {
      from?: string;
      to?: string;
      entity?: string;
      limit?: string;
      postId?: string;
      targetPostId?: string;
      action?: string;
    };
  }>(
    '/api/trace',
    { schema: { tags: ['trace'], summary: '按模拟时间区间查决策轨迹（postId/targetPostId/action 精确关联块）', operationId: 'getTrace' } },
    async (req, reply) => {
      const id = await activeWorldId();
      if (!id) {
        reply.status(502);
        return { error: 'no active world' };
      }
      const num = (v: string | undefined): number | undefined => {
        if (v === undefined) return undefined;
        const n = Number(v);
        return Number.isFinite(n) ? n : undefined;
      };
      const events = traceReader.query(id, {
        from: num(req.query.from),
        to: num(req.query.to),
        entity: req.query.entity || undefined,
        limit: num(req.query.limit),
        postId: req.query.postId || undefined,
        targetPostId: req.query.targetPostId || undefined,
        action: req.query.action || undefined,
      });
      return { events };
    },
  );

  /** GM/Agent 决策日志（gm_agent_log）：生活线推演 / RP 回合 / Status 回写的完整审计，detail 可回放。 */
  app.get<{ Querystring: { kind?: string; limit?: string; beforeId?: string } }>(
    '/api/agent-logs',
    { schema: { tags: ['trace'], summary: '读 GM/Agent 决策日志（观测面板回放用，新在前）', operationId: 'getAgentLogs' } },
    async (req, reply) => {
      const id = await activeWorldId();
      if (!id) {
        reply.status(502);
        return { error: 'no active world' };
      }
      const num = (v: string | undefined): number | undefined => {
        if (v === undefined) return undefined;
        const n = Number(v);
        return Number.isFinite(n) ? n : undefined;
      };
      return {
        logs: traceReader.agentLogs(id, {
          kind: req.query.kind || undefined,
          limit: num(req.query.limit),
          beforeId: num(req.query.beforeId),
        }),
      };
    },
  );

  // --- 叙事层：生活线运行态（只读 npc-state.db）+ 世界旁白文件 ---

  const npcStateReader = new NpcStateReader(DATA_DIR);

  app.get<{ Querystring: { includeArchived?: string } }>(
    '/api/lifelines',
    { schema: { tags: ['narrative'], summary: '读全部角色的生活线运行态（userId 由前端经 npc-profiles 映射 handle）', operationId: 'getLifelines' } },
    async (req, reply) => {
      const id = await requireWorld(reply);
      if (!id) return reply;
      return { lines: npcStateReader.lifelines(id, req.query.includeArchived === '1') };
    },
  );

  app.get<{ Querystring: { status?: string } }>(
    '/api/life-intents',
    { schema: { tags: ['narrative'], summary: '读全部角色的发帖意向（缺省只列待发；时间轴意向块用）', operationId: 'getLifeIntents' } },
    async (req, reply) => {
      const id = await requireWorld(reply);
      if (!id) return reply;
      return { intents: npcStateReader.intents(id, req.query.status === 'all' ? 'all' : 'pending') };
    },
  );

  app.get(
    '/api/narrative',
    { schema: { tags: ['narrative'], summary: '读世界旁白剧情（narrative.yaml，时间为模拟毫秒）', operationId: 'getNarrative' } },
    async (_req, reply) => {
      const id = await requireWorld(reply);
      if (!id) return reply;
      return readNarrative(DATA_DIR, id);
    },
  );

  app.put<{ Body: { events?: NarrativeEvent[] } }>(
    '/api/narrative',
    { schema: { tags: ['narrative'], summary: '写世界旁白剧情（整文件替换，规范化落盘）', operationId: 'putNarrative' } },
    async (req, reply) => {
      const id = await requireWorld(reply);
      if (!id) return reply;
      try {
        return await writeNarrative(DATA_DIR, id, req.body?.events ?? []);
      } catch (err) {
        return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
      }
    },
  );

  app.get<{ Params: { handle: string } }>(
    '/api/npc-concerns/:handle',
    { schema: { tags: ['narrative'], summary: '读某角色的心事档案（concerns.yaml，时间为模拟毫秒）', operationId: 'getNpcConcerns' } },
    async (req, reply) => {
      const id = await requireWorld(reply);
      if (!id) return reply;
      return readConcerns(DATA_DIR, id, req.params.handle);
    },
  );

  app.put<{ Params: { handle: string }; Body: { concerns?: ConcernEntry[] } }>(
    '/api/npc-concerns/:handle',
    { schema: { tags: ['narrative'], summary: '写某角色的心事档案（整表替换，规范化落盘）', operationId: 'putNpcConcerns' } },
    async (req, reply) => {
      const id = await requireWorld(reply);
      if (!id) return reply;
      try {
        return await writeConcerns(DATA_DIR, id, req.params.handle, req.body?.concerns ?? []);
      } catch (err) {
        return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
      }
    },
  );

  // 时间轴「填过去」：以指定身份、回溯时间戳发一条历史帖（经社交站 admin 代理发帖，即时落库）。
  // authorId 由面板从 roster 传（时间轴聚合已带各账号 id）；createdAt=世界模拟毫秒（不传=现在）。
  app.post<{ Body: { authorId: number; content: string; createdAt?: number; replyToId?: number; quoteOfId?: number } }>(
    '/api/timeline/post',
    { schema: { tags: ['timeline'], summary: '以指定身份/时间戳发帖（代理 admin，建历史/回复/引用）', operationId: 'createTimelinePost' } },
    (req, reply) => adminFetch('/api/admin/posts', { method: 'POST', body: req.body ?? {} }, reply),
  );

  // 时间轴「排未来」：待发帖存世界文件 scheduled-posts.json（编辑器直写、世界自包含）。
  app.get(
    '/api/timeline/scheduled',
    { schema: { tags: ['timeline'], summary: '读排程帖（scheduled-posts.json）', operationId: 'getScheduledPosts' } },
    async (_req, reply) => {
      const id = await requireWorld(reply);
      if (!id) return reply;
      return readScheduled(DATA_DIR, id);
    },
  );

  app.put<{ Body: { posts?: ScheduledPost[] } }>(
    '/api/timeline/scheduled',
    { schema: { tags: ['timeline'], summary: '写排程帖（整文件替换，按时间排序落盘）', operationId: 'putScheduledPosts' } },
    async (req, reply) => {
      const id = await requireWorld(reply);
      if (!id) return reply;
      try {
        return await writeScheduled(DATA_DIR, id, req.body?.posts ?? []);
      } catch (err) {
        return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
      }
    },
  );

  // 世界数据统计（观察面板）：代理社交站 admin 聚合端点。
  app.get(
    '/api/stats',
    { schema: { tags: ['stats'], summary: '世界数据统计（代理 admin 聚合）', operationId: 'getStats' } },
    (_req, reply) => adminFetch('/api/admin/stats', { method: 'GET' }, reply),
  );

  // LLM 用量账本（「用量」面板）：只读直连 data/llm-usage.db（模拟器独占写；没跑过返回空集）。
  const usageReader = new UsageReader(DATA_DIR);
  app.get<{ Querystring: { days?: string; world?: string } }>(
    '/api/llm-usage',
    { schema: { tags: ['llm'], summary: 'LLM 用量聚合（近 N 日，按日/供应商/模型/环节/世界）', operationId: 'getLlmUsage' } },
    async (req) => {
      const days = Number(req.query.days ?? 7) || 7;
      return {
        rows: usageReader.recentDays(days, req.query.world || undefined),
        worlds: usageReader.worlds(),
      };
    },
  );
  app.get<{ Querystring: { providerId: string; sinceMs?: string } }>(
    '/api/llm-usage/since',
    { schema: { tags: ['llm'], summary: '某供应商自某时刻起的按模型用量（总额进度用）', operationId: 'getLlmUsageSince' } },
    async (req, reply) => {
      const providerId = req.query.providerId;
      if (!providerId) return reply.code(400).send({ error: 'providerId is required' });
      return { byModel: usageReader.sinceByModel(providerId, Number(req.query.sinceMs ?? 0) || 0) };
    },
  );
  app.get(
    '/api/llm-prices',
    { schema: { tags: ['llm'], summary: '内置资费表（data/global-config/llm-prices.json）', operationId: 'getLlmPrices' } },
    async () => {
      try {
        const raw = (await readFile(path.join(DATA_DIR, 'global-config', 'llm-prices.json'), 'utf-8')).replace(/^﻿/, '');
        return JSON.parse(raw) as unknown;
      } catch {
        return { asOf: '', entries: [] };
      }
    },
  );

  // 世界级媒体列表（媒体库面板）：代理 admin；文件流仍走既有 /api/media-file/:id 代理。
  app.get<{ Querystring: { limit?: string; beforeId?: string; type?: string; ownerId?: string } }>(
    '/api/world-media',
    { schema: { tags: ['media'], summary: '世界级媒体列表（代理 admin，带所有者）', operationId: 'listWorldMedia' } },
    (req, reply) => {
      const qs = new URLSearchParams();
      for (const k of ['limit', 'beforeId', 'type', 'ownerId'] as const) {
        const v = req.query[k];
        if (v !== undefined && v !== '') qs.set(k, String(v));
      }
      const suffix = qs.toString() ? `?${qs.toString()}` : '';
      return adminFetch(`/api/admin/media${suffix}`, { method: 'GET' }, reply);
    },
  );

  // 社交图谱（图谱面板）：代理 admin（账号节点 + 关注边）。
  app.get(
    '/api/graph',
    { schema: { tags: ['stats'], summary: '社交图谱（代理 admin）', operationId: 'getGraph' } },
    (_req, reply) => adminFetch('/api/admin/graph', { method: 'GET' }, reply),
  );

  // 通用 admin 代理（合并后的「设置」面板：媒体图源 / 视频工具）：把 /api/social-admin/<rest> 原样
  // 带 admin key 转发到社交站 /api/<rest>，method/query/body 透传。社交站 makeAuthOrAdmin 凭 key 放行媒体/工具端点。
  app.all<{ Params: Record<string, string>; Querystring: Record<string, unknown>; Body: unknown }>(
    '/api/social-admin/*',
    { schema: { tags: ['meta'], summary: '通用 admin 代理（设置面板：媒体图源/视频工具）', operationId: 'socialAdminProxy' } },
    async (req, reply) => {
      const rest = req.params['*'] ?? '';
      const u = new URL(`${SOCIAL_API}/api/${rest}`);
      for (const [k, v] of Object.entries(req.query)) {
        if (v != null) u.searchParams.set(k, String(v));
      }
      const method = req.method.toUpperCase();
      const hasBody = method !== 'GET' && method !== 'HEAD' && req.body != null;
      try {
        const res = await fetch(u, {
          method,
          headers: {
            Authorization: `Bearer ${ADMIN_KEY}`,
            ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
          },
          ...(hasBody ? { body: JSON.stringify(req.body) } : {}),
        });
        reply.status(res.status);
        if (res.status === 204) return null;
        const text = await res.text();
        return text ? JSON.parse(text) : null;
      } catch {
        reply.status(502);
        return { error: 'social server unreachable' };
      }
    },
  );

  // 派系与对立表（rivals.json）：faction → 对家 faction 名列表，编辑器直写世界文件。
  app.get(
    '/api/factions',
    { schema: { tags: ['factions'], summary: '读派系对立表（rivals.json）', operationId: 'getFactions' } },
    async (_req, reply) => {
      const id = await requireWorld(reply);
      if (!id) return reply;
      return readFactions(DATA_DIR, id);
    },
  );

  app.put<{ Body: { rivals?: FactionRivals } }>(
    '/api/factions',
    { schema: { tags: ['factions'], summary: '写派系对立表（整文件替换，键排序落盘）', operationId: 'putFactions' } },
    async (req, reply) => {
      const id = await requireWorld(reply);
      if (!id) return reply;
      try {
        return await writeFactions(DATA_DIR, id, req.body?.rivals ?? {});
      } catch (err) {
        return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
      }
    },
  );

  // 确定性层调参：全局默认（只读）+ 世界覆盖（可写 tuning.json）。
  app.get(
    '/api/tuning',
    { schema: { tags: ['tuning'], summary: '读确定性层调参（全局默认 + 世界覆盖）', operationId: 'getTuning' } },
    async (_req, reply) => {
      const id = await requireWorld(reply);
      if (!id) return reply;
      return readTuning(DATA_DIR, id);
    },
  );

  app.put<{ Body: { overrides?: unknown } }>(
    '/api/tuning',
    { schema: { tags: ['tuning'], summary: '写世界级调参覆盖（整文件替换 tuning.json）', operationId: 'putTuning' } },
    async (req, reply) => {
      const id = await requireWorld(reply);
      if (!id) return reply;
      try {
        return await writeTuning(DATA_DIR, id, req.body?.overrides ?? {});
      } catch (err) {
        return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
      }
    },
  );

  // 生活线运行态手改与手动推演：经模拟器控制口（单写者原则），模拟器不在跑返回 503。
  app.post<{ Body: unknown }>(
    '/api/lifeline/run',
    { schema: { tags: ['narrative'], summary: '手动触发一次生活线推演（经模拟器控制口）', operationId: 'runLifeline' } },
    (req, reply) => proxySim('/lifeline/run', req.body, reply),
  );

  app.put<{ Body: unknown }>(
    '/api/lifeline/runtime',
    { schema: { tags: ['narrative'], summary: '手改一条生活线运行态（经模拟器控制口写 npc-state.db）', operationId: 'editLifelineRuntime' } },
    (req, reply) => proxySim('/lifeline/edit', req.body, reply),
  );

  app.post<{ Body: unknown }>(
    '/api/story/run',
    { schema: { tags: ['narrative'], summary: '手动触发一次剧情推演——写旁白事件/建调一时话题（经模拟器控制口，可带作者引导语）', operationId: 'runStory' } },
    (req, reply) => proxySim('/story/run', req.body, reply),
  );

  // 铺历史（清单 #30）：给选中话题生成一批历史帖草稿（不入库，供审核）+ 审核后以回溯时间戳发出。均经模拟器控制口（单写者，没起模拟器返回 503）。
  app.post<{ Body: unknown }>(
    '/api/history/draft',
    { schema: { tags: ['history'], summary: '铺历史：生成历史帖草稿（经模拟器控制口，不入库供审核）', operationId: 'draftHistory' } },
    (req, reply) => proxySim('/history/draft', req.body, reply),
  );

  app.post<{ Body: unknown }>(
    '/api/history/commit',
    { schema: { tags: ['history'], summary: '铺历史：把审核后的草稿以回溯时间戳发出（经模拟器控制口建号+发帖）', operationId: 'commitHistory' } },
    (req, reply) => proxySim('/history/commit', req.body, reply),
  );

  // 自动导演（docs/llm-layer/m5-gm-director.md）：配置 = 世界文件 gm.json 直读写（模拟器现读即生效）；
  // 运行状态 = 经模拟器控制口（没跑 503，面板显示离线）。
  app.get(
    '/api/gm-config',
    { schema: { tags: ['narrative'], summary: '读自动导演配置（gm.json：开关 + 长期导演方针；缺文件=关）', operationId: 'getGmConfig' } },
    async (_req, reply) => {
      const id = await requireWorld(reply);
      if (!id) return reply;
      return readGmFile(DATA_DIR, id);
    },
  );

  app.put<{ Body: { enabled?: boolean; standingGuidance?: string } }>(
    '/api/gm-config',
    { schema: { tags: ['narrative'], summary: '写自动导演配置（整文件替换、原子落盘，模拟器下轮检查即生效）', operationId: 'putGmConfig' } },
    async (req, reply) => {
      const id = await requireWorld(reply);
      if (!id) return reply;
      try {
        return await writeGmFile(DATA_DIR, id, req.body ?? {});
      } catch (err) {
        return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
      }
    },
  );

  // 真人玩家册 / 光环旋钮（design.md「拟真性防护」）：世界文件 aura.json 直读写（模拟器现读即生效）。
  app.get(
    '/api/aura-config',
    { schema: { tags: ['narrative'], summary: '读真人玩家册（aura.json：handle→光环档位；缺文件=空册）', operationId: 'getAuraConfig' } },
    async (_req, reply) => {
      const id = await requireWorld(reply);
      if (!id) return reply;
      return readAuraFile(DATA_DIR, id);
    },
  );

  app.put<{ Body: { entries?: Record<string, string> } }>(
    '/api/aura-config',
    { schema: { tags: ['narrative'], summary: '写真人玩家册（整文件替换、原子落盘，模拟器下轮观察即生效）', operationId: 'putAuraConfig' } },
    async (req, reply) => {
      const id = await requireWorld(reply);
      if (!id) return reply;
      try {
        return await writeAuraFile(DATA_DIR, id, (req.body ?? {}) as Partial<AuraConfig>);
      } catch (err) {
        return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
      }
    },
  );

  // 真人玩家档案（design.md「拟真性防护」+ m5-player-presence.md §2）：世界文件 players/<handle>/profile.yaml。
  app.get(
    '/api/player-profiles',
    { schema: { tags: ['narrative'], summary: '列出有档案的真人玩家 handle', operationId: 'listPlayerProfiles' } },
    async (_req, reply) => {
      const id = await requireWorld(reply);
      if (!id) return reply;
      return { handles: await listPlayerHandles(DATA_DIR, id) };
    },
  );

  app.get<{ Params: { handle: string } }>(
    '/api/player-profile/:handle',
    { schema: { tags: ['narrative'], summary: '读某真人玩家档案（profile.yaml；缺文件=空档）', operationId: 'getPlayerProfile' } },
    async (req, reply) => {
      const id = await requireWorld(reply);
      if (!id) return reply;
      return readPlayerFile(DATA_DIR, id, req.params.handle);
    },
  );

  app.put<{ Params: { handle: string }; Body: Partial<PlayerProfile> }>(
    '/api/player-profile/:handle',
    { schema: { tags: ['narrative'], summary: '写某真人玩家档案（整档替换、原子落盘，模拟器起世界/切世界时载入）', operationId: 'putPlayerProfile' } },
    async (req, reply) => {
      const id = await requireWorld(reply);
      if (!id) return reply;
      try {
        return await writePlayerFile(DATA_DIR, id, req.params.handle, req.body ?? {});
      } catch (err) {
        return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
      }
    },
  );

  app.get(
    '/api/gm-status',
    { schema: { tags: ['narrative'], summary: '自动导演运行状态（今日次数/上次自动运行/下次节律预计；经模拟器控制口，没跑 503）', operationId: 'getGmStatus' } },
    async (_req, reply) => {
      try {
        const res = await fetch(`${SIM_CONTROL}/gm/status`);
        reply.status(res.status);
        return await res.json();
      } catch {
        reply.status(503);
        return { error: 'simulator not running' };
      }
    },
  );

  /** 轨迹实时推流（SSE）。 */
  app.get(
    '/api/trace/stream',
    { schema: { tags: ['trace'], summary: '决策轨迹实时推流（SSE）', operationId: 'streamTrace' } },
    (req, reply) => {
      reply.raw.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'Access-Control-Allow-Origin': '*',
      });
      reply.raw.write('event: ready\ndata: {}\n\n');
      reply.hijack();
      const unregister = traceSse.addClient(reply.raw);
      req.raw.on('close', unregister);
    },
  );

  /** 轨迹 ingest：模拟器落盘后尽力而为 POST 一份，后端转发给时间轴 SSE 订阅者。 */
  app.post<{ Body: StoredSimTraceEvent }>(
    '/api/trace/ingest',
    { schema: { tags: ['trace'], summary: '模拟器推送轨迹入口（转发 SSE）', operationId: 'ingestTrace' } },
    async (req, reply) => {
      const e = req.body;
      if (!e || typeof e.id !== 'number' || typeof e.entity !== 'string') {
        reply.status(400);
        return { error: 'bad trace event' };
      }
      traceSse.broadcast(e);
      return { ok: true };
    },
  );

  // --- 内容池：读写当前世界的三层池文件（编辑器后端是唯一写方，模拟器只读 + 热重载） ---

  app.get(
    '/api/content-pools',
    { schema: { tags: ['pools'], summary: '读当前世界内容池三层（组件/语法/池，带 provenance）', operationId: 'getContentPools' } },
    async (_req, reply) => {
      const id = await activeWorldId();
      if (!id) {
        reply.status(502);
        return { error: 'no active world' };
      }
      return await readPools(DATA_DIR, id);
    },
  );

  app.post<{ Body: { layer?: PoolLayer; key?: string; entry?: unknown; scope?: PoolScope; group?: string } }>(
    '/api/content-pools/save',
    { schema: { tags: ['pools'], summary: '新建/更新一个条目（一条一文件，分组=子文件夹，缺 scope 则落世界层）', operationId: 'saveContentPool' } },
    async (req, reply) => {
      const id = await activeWorldId();
      if (!id) {
        reply.status(502);
        return { error: 'no active world' };
      }
      const { layer, key, entry, scope, group } = req.body ?? {};
      if ((layer !== 'component' && layer !== 'grammar' && layer !== 'pool') || !key) {
        reply.status(400);
        return { error: 'bad layer/key' };
      }
      try {
        await saveEntry(DATA_DIR, id, { layer, key, entry, scope, group });
        return { ok: true };
      } catch (err) {
        reply.status(400);
        return { error: String(err) };
      }
    },
  );

  app.post<{ Body: { layer?: PoolLayer; key?: string; scope?: PoolScope; group?: string } }>(
    '/api/content-pools/delete',
    { schema: { tags: ['pools'], summary: '删除一个条目（删其 <分组?>/<名字>.json）', operationId: 'deleteContentPool' } },
    async (req, reply) => {
      const id = await activeWorldId();
      if (!id) {
        reply.status(502);
        return { error: 'no active world' };
      }
      const { layer, key, scope, group } = req.body ?? {};
      if ((layer !== 'component' && layer !== 'grammar' && layer !== 'pool') || !key || (scope !== 'global' && scope !== 'world')) {
        reply.status(400);
        return { error: 'bad layer/key/scope' };
      }
      try {
        await deleteEntry(DATA_DIR, id, { layer, key, scope, group });
        return { ok: true };
      } catch (err) {
        reply.status(400);
        return { error: String(err) };
      }
    },
  );

  // --- 真人玩家账号台（真人编辑页）：列/建真人号 + 免密登录票 ---
  // 列号复用社交站 admin 列账号（带 isBot，前端默认只显真人 is_bot=0）。
  app.get(
    '/api/players',
    { schema: { tags: ['players'], summary: '列全部账号（带 isBot，代理 admin）', operationId: 'listPlayers' } },
    (_req, reply) => adminFetch('/api/admin/users', { method: 'GET' }, reply),
  );

  // 建真人号：代理 admin 建号并强制 isBot=false（真人号，跳过拟真命名限制）。
  app.post<{ Body: { handle?: string; displayName?: string; password?: string } }>(
    '/api/players',
    { schema: { tags: ['players'], summary: '建真人账号（is_bot=0，代理 admin）', operationId: 'createPlayer' } },
    (req, reply) => adminFetch('/api/admin/users', { method: 'POST', body: { ...(req.body ?? {}), isBot: false } }, reply),
  );

  // 免密「进去玩」：为该账号换一张 login-as 票，拼成社交站前端登录 URL 返回，供 renderer 打开系统浏览器。
  app.post<{ Params: { userId: string } }>(
    '/api/players/:userId/login-ticket',
    { schema: { tags: ['players'], summary: '取该账号的免密登录 URL（login-as 票据 → 前端 #login）', operationId: 'playerLoginTicket' } },
    async (req, reply) => {
      const token = await loginAsToken(Number(req.params.userId));
      if (!token) {
        reply.status(502);
        return { error: 'login-as failed' };
      }
      return { url: `${WEB_URL}/#login=${encodeURIComponent(token)}` };
    },
  );

  // 改某账号密码（代理 admin，绝对写入，≥6 位）。
  app.post<{ Params: { userId: string }; Body: { password?: string } }>(
    '/api/players/:userId/password',
    { schema: { tags: ['players'], summary: '改该账号密码（代理 admin，≥6 位）', operationId: 'setPlayerPassword' } },
    (req, reply) => adminFetch(`/api/admin/users/${encodeURIComponent(req.params.userId)}/password`, { method: 'POST', body: req.body ?? {} }, reply),
  );

  // --- NPC 设计器：建号 + 读写 NPC 档案（代理社交站 admin，带 key；renderer 不直连社交站） ---

  // 列全部 NPC 档案（被驱动账号）。
  app.get(
    '/api/npc-profiles',
    { schema: { tags: ['npc'], summary: '列 NPC 档案（代理 admin）', operationId: 'listNpcProfiles' } },
    (_req, reply) => adminFetch('/api/admin/npc-profiles', { method: 'GET' }, reply),
  );

  // 写某账号 NPC 档案（upsert，文件为准、模拟器下次切世界/刷新驱动）。
  app.put<{ Params: { userId: string }; Body: unknown }>(
    '/api/npc-profiles/:userId',
    { schema: { tags: ['npc'], summary: '写某账号 NPC 档案（代理 admin）', operationId: 'upsertNpcProfile' } },
    (req, reply) =>
      adminFetch(`/api/admin/npc-profiles/${encodeURIComponent(req.params.userId)}`, { method: 'PUT', body: req.body ?? {} }, reply),
  );

  // 删某账号 NPC 档案（账号本身不删，仅退出被驱动）。
  app.delete<{ Params: { userId: string } }>(
    '/api/npc-profiles/:userId',
    { schema: { tags: ['npc'], summary: '删某账号 NPC 档案（代理 admin）', operationId: 'deleteNpcProfile' } },
    (req, reply) =>
      adminFetch(`/api/admin/npc-profiles/${encodeURIComponent(req.params.userId)}`, { method: 'DELETE' }, reply),
  );

  // 建号（is_bot=1，拒绝暴露虚拟身份的命名，由社交站校验）。
  app.post<{ Body: unknown }>(
    '/api/npc-accounts',
    { schema: { tags: ['npc'], summary: '代理建号（is_bot，命名校验在社交站）', operationId: 'createNpcAccount' } },
    (req, reply) => adminFetch('/api/admin/users', { method: 'POST', body: req.body ?? {} }, reply),
  );

  // --- 设定文档 lore（代理社交站 admin；活动世界的 data/worlds/<id>/lore/*.md） ---
  // 路径含中文 + 子文件夹斜杠：逐段编码、保留 '/'（整体编码会把分隔符转成 %2F 致错）。
  const encLore = (p: string) => p.split('/').map(encodeURIComponent).join('/');

  // 列设定文档（含摘要 / 大小 / outlinks）。
  app.get(
    '/api/lore',
    { schema: { tags: ['lore'], summary: '列设定文档（代理 admin）', operationId: 'listLore' } },
    (_req, reply) => adminFetch('/api/admin/lore', { method: 'GET' }, reply),
  );

  // 全文搜索（静态段，注册在通配 /api/lore/* 之前；find-my-way 静态优先于通配）。
  app.get<{ Querystring: { q?: string } }>(
    '/api/lore/search',
    { schema: { tags: ['lore'], summary: '全文搜索设定文档（代理 admin）', operationId: 'searchLore' } },
    (req, reply) =>
      adminFetch(`/api/admin/lore/search?q=${encodeURIComponent(req.query.q ?? '')}`, { method: 'GET' }, reply),
  );

  // 读 / 写 / 删某设定文档（通配段支持子文件夹路径）。
  app.get<{ Params: { '*': string } }>(
    '/api/lore/*',
    { schema: { tags: ['lore'], summary: '读设定文档（代理 admin）', operationId: 'readLore' } },
    (req, reply) => adminFetch(`/api/admin/lore/${encLore(req.params['*'])}`, { method: 'GET' }, reply),
  );
  app.put<{ Params: { '*': string }; Body: unknown }>(
    '/api/lore/*',
    { schema: { tags: ['lore'], summary: '写设定文档（代理 admin）', operationId: 'writeLore' } },
    (req, reply) =>
      adminFetch(`/api/admin/lore/${encLore(req.params['*'])}`, { method: 'PUT', body: req.body ?? {} }, reply),
  );
  app.delete<{ Params: { '*': string } }>(
    '/api/lore/*',
    { schema: { tags: ['lore'], summary: '删设定文档（代理 admin）', operationId: 'deleteLore' } },
    (req, reply) => adminFetch(`/api/admin/lore/${encLore(req.params['*'])}`, { method: 'DELETE' }, reply),
  );

  // 预览：代理到模拟器本地控制接口，用其活引擎组装（模拟器未运行则 503，renderer 优雅提示）。
  app.post(
    '/api/content-pools/preview',
    { schema: { tags: ['pools'], summary: '内容池预览（代理模拟器活引擎）', operationId: 'previewContentPool' } },
    async (req, reply) => {
      try {
        const res = await fetch(`${SIM_CONTROL}/preview`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(req.body ?? {}),
        });
        reply.status(res.status);
        return await res.json();
      } catch {
        reply.status(503);
        return { error: 'simulator not running' };
      }
    },
  );

  // 提示词预览：代理到模拟器本地控制接口（用其下行桥真引擎拼提示词）。模拟器未运行则 503。
  const proxySim = async (subPath: string, body: unknown, reply: FastifyReply): Promise<unknown> => {
    try {
      const res = await fetch(`${SIM_CONTROL}${subPath}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body ?? {}),
      });
      reply.status(res.status);
      return await res.json();
    } catch {
      reply.status(503);
      return { error: 'simulator not running' };
    }
  };

  app.post<{ Body: unknown }>(
    '/api/prompt-preview',
    { schema: { tags: ['prompt'], summary: '提示词预览（代理模拟器下行桥真引擎）', operationId: 'previewPrompt' } },
    (req, reply) => proxySim('/preview-prompt', req.body, reply),
  );

  app.post<{ Body: unknown }>(
    '/api/prompt-preview/run',
    { schema: { tags: ['prompt'], summary: '提示词真跑一次（代理模拟器 RP 生成）', operationId: 'runPromptPreview' } },
    (req, reply) => proxySim('/preview-prompt/run', req.body, reply),
  );

  app.post<{ Body: unknown }>(
    '/api/preview-status',
    { schema: { tags: ['prompt'], summary: 'Status 反向预览（代理模拟器 Status agent）', operationId: 'previewStatus' } },
    (req, reply) => proxySim('/preview-status', req.body, reply),
  );

  // --- 氛围人口册（docs/m5-ambient-population.md）：名册只读展示 + 锚点声明读写 + 控制口代理 ---

  app.get(
    '/api/ambient/roster',
    { schema: { tags: ['ambient'], summary: '读氛围人口册（ambient-roster.json 落盘快照，只读；改条目走控制口）', operationId: 'getAmbientRoster' } },
    async (_req, reply) => {
      const id = await requireWorld(reply);
      if (!id) return reply;
      return readAmbientRoster(DATA_DIR, id);
    },
  );

  app.get(
    '/api/ambient/anchors',
    { schema: { tags: ['ambient'], summary: '读锚点氛围号声明（ambient-anchors.json，作者配置）', operationId: 'getAmbientAnchors' } },
    async (_req, reply) => {
      const id = await requireWorld(reply);
      if (!id) return reply;
      return readAmbientAnchors(DATA_DIR, id);
    },
  );

  app.put<{ Body: { anchors?: AmbientAnchorDef[] } }>(
    '/api/ambient/anchors',
    { schema: { tags: ['ambient'], summary: '写锚点氛围号声明（整文件替换；同步实体化经 POST /api/ambient/sync-anchors）', operationId: 'putAmbientAnchors' } },
    async (req, reply) => {
      const id = await requireWorld(reply);
      if (!id) return reply;
      try {
        return await writeAmbientAnchors(DATA_DIR, id, req.body?.anchors ?? []);
      } catch (err) {
        return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
      }
    },
  );

  app.post<{ Body: unknown }>(
    '/api/ambient/update',
    { schema: { tags: ['ambient'], summary: '改一条人口册条目（sketch/activity；单写者原则，经模拟器控制口落盘）', operationId: 'updateAmbientEntry' } },
    (req, reply) => proxySim('/ambient/update', req.body, reply),
  );

  app.post(
    '/api/ambient/sync-anchors',
    { schema: { tags: ['ambient'], summary: '按锚点声明同步人口册（新声明建号入册、已有条目回灌；经模拟器控制口）', operationId: 'syncAmbientAnchors' } },
    (req, reply) => proxySim('/ambient/sync-anchors', req.body, reply),
  );

  // --- 氛围号名单（docs/m5-ambient-name-lists.md）：声明读写 + 预铸代理 ---

  app.get(
    '/api/ambient/name-lists',
    { schema: { tags: ['ambient'], summary: '读氛围号名单（ambient-name-lists.json，作者配置）+ 每份名单已消耗名字数', operationId: 'getAmbientNameLists' } },
    async (_req, reply) => {
      const id = await requireWorld(reply);
      if (!id) return reply;
      return readAmbientNameLists(DATA_DIR, id);
    },
  );

  app.put<{ Body: AmbientNameListsFile }>(
    '/api/ambient/name-lists',
    { schema: { tags: ['ambient'], summary: '写氛围号名单（整文件替换；模拟器现造时现读，存盘即生效）', operationId: 'putAmbientNameLists' } },
    async (req, reply) => {
      const id = await requireWorld(reply);
      if (!id) return reply;
      try {
        return await writeAmbientNameLists(DATA_DIR, id, {
          ...(req.body?.useGrammarFallback !== undefined ? { useGrammarFallback: req.body.useGrammarFallback } : {}),
          lists: req.body?.lists ?? [],
        });
      } catch (err) {
        return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
      }
    },
  );

  app.post<{ Body: unknown }>(
    '/api/ambient/premint',
    { schema: { tags: ['ambient'], summary: '从指定名单预铸若干氛围号（建号+登录+头像+入册；经模拟器控制口，需模拟器在跑）', operationId: 'premintAmbient' } },
    (req, reply) => proxySim('/ambient/premint', req.body, reply),
  );

  // --- 话题（docs/m5-topic-dossier.md）：档案 = 世界文件夹直读写；一时话题运行行 = 代理社交站 admin topics ---

  app.get(
    '/api/topics/dossiers',
    { schema: { tags: ['topics'], summary: '列话题档案（topics/<话题名>/ 文件夹，长期与一时的档案都在）', operationId: 'listTopicDossiers' } },
    async (_req, reply) => {
      const id = await requireWorld(reply);
      if (!id) return reply;
      return { topics: await listTopicDossiers(DATA_DIR, id) };
    },
  );

  app.put<{ Params: { name: string }; Body: { dossier?: unknown; fewshot?: unknown } }>(
    '/api/topics/dossiers/:name',
    { schema: { tags: ['topics'], summary: '写一个话题档案（dossier.json + fewshot.json，存盘即被模拟器读到）', operationId: 'putTopicDossier' } },
    async (req, reply) => {
      const id = await requireWorld(reply);
      if (!id) return reply;
      try {
        return await writeTopicDossier(
          DATA_DIR,
          id,
          req.params.name,
          (req.body?.dossier ?? {}) as never,
          Array.isArray(req.body?.fewshot) ? (req.body.fewshot as never) : [],
        );
      } catch (err) {
        return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
      }
    },
  );

  app.delete<{ Params: { name: string } }>(
    '/api/topics/dossiers/:name',
    { schema: { tags: ['topics'], summary: '删一个话题档案（整个文件夹）', operationId: 'deleteTopicDossier' } },
    async (req, reply) => {
      const id = await requireWorld(reply);
      if (!id) return reply;
      try {
        await deleteTopicDossier(DATA_DIR, id, req.params.name);
        return { ok: true };
      } catch (err) {
        return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
      }
    },
  );

  app.get(
    '/api/topics/active',
    { schema: { tags: ['topics'], summary: '列一时话题（代理 admin topics）', operationId: 'listActiveTopics' } },
    (_req, reply) => adminFetch('/api/admin/topics', { method: 'GET' }, reply),
  );
  app.post<{ Body: unknown }>(
    '/api/topics/active',
    { schema: { tags: ['topics'], summary: '建一时话题（代理 admin）', operationId: 'createActiveTopic' } },
    (req, reply) => adminFetch('/api/admin/topics', { method: 'POST', body: req.body ?? {} }, reply),
  );
  app.put<{ Params: { id: string }; Body: unknown }>(
    '/api/topics/active/:id',
    { schema: { tags: ['topics'], summary: '改一时话题（代理 admin）', operationId: 'updateActiveTopic' } },
    (req, reply) => adminFetch(`/api/admin/topics/${encodeURIComponent(req.params.id)}`, { method: 'PUT', body: req.body ?? {} }, reply),
  );
  app.delete<{ Params: { id: string } }>(
    '/api/topics/active/:id',
    { schema: { tags: ['topics'], summary: '删一时话题（代理 admin）', operationId: 'deleteActiveTopic' } },
    (req, reply) => adminFetch(`/api/admin/topics/${encodeURIComponent(req.params.id)}`, { method: 'DELETE' }, reply),
  );

  app.post<{ Body: unknown }>(
    '/api/inventory/list',
    { schema: { tags: ['inventory'], summary: '库存查询（代理模拟器只读控制口，LLM 预生成库存观察）', operationId: 'listInventory' } },
    (req, reply) => proxySim('/inventory/list', req.body, reply),
  );

  app.post<{ Body: unknown }>(
    '/api/inventory/revive',
    { schema: { tags: ['inventory'], summary: '手动复活退役库存（强制再次使用：退役→在役、重置复用闸、删发布进度）', operationId: 'reviveInventory' } },
    (req, reply) => proxySim('/inventory/revive', req.body, reply),
  );

  app.post<{ Body: unknown }>(
    '/api/npc-vars',
    { schema: { tags: ['npc'], summary: '读某 NPC 变量现值（运行时变量视图 + 性格细项派生/生效值，代理模拟器控制口）', operationId: 'getNpcVars' } },
    (req, reply) => proxySim('/npc-vars', req.body, reply),
  );

  app.post<{ Body: unknown }>(
    '/api/npc-vars/set',
    { schema: { tags: ['npc'], summary: '写某 NPC 一个运行时变量现值（单写者原则：经模拟器落 npc-state.db）', operationId: 'setNpcVar' } },
    (req, reply) => proxySim('/npc-vars/set', req.body, reply),
  );

  app.post<{ Body: unknown }>(
    '/api/var-log',
    { schema: { tags: ['npc'], summary: '读某 NPC 变量值变化流水（代理模拟器控制口，新的在前）', operationId: 'getVarLog' } },
    (req, reply) => proxySim('/var-log', req.body, reply),
  );

  // --- LLM 配置：代理社交站 admin llm-config（规范配置入口，与 server AgentRunner 同一份 data/llm-config.json）。 ---

  app.get(
    '/api/llm-config',
    { schema: { tags: ['llm'], summary: '读 LLM 配置（代理 admin，key 打码）', operationId: 'getLlmConfig' } },
    (_req, reply) => adminFetch('/api/admin/llm-config', { method: 'GET' }, reply),
  );

  app.put<{ Body: unknown }>(
    '/api/llm-config',
    { schema: { tags: ['llm'], summary: '存 LLM 配置（代理 admin）', operationId: 'putLlmConfig' } },
    (req, reply) => adminFetch('/api/admin/llm-config', { method: 'PUT', body: req.body ?? {} }, reply),
  );

  app.post<{ Body: unknown }>(
    '/api/llm-config/fetch-models',
    { schema: { tags: ['llm'], summary: '拉模型列表（代理 admin）', operationId: 'fetchLlmModels' } },
    (req, reply) => adminFetch('/api/admin/llm-config/fetch-models', { method: 'POST', body: req.body ?? {} }, reply),
  );

  app.post<{ Body: unknown }>(
    '/api/llm-config/test',
    { schema: { tags: ['llm'], summary: '测试连接：按协议真发一个最小请求（代理 admin）', operationId: 'testLlmConnection' } },
    (req, reply) => adminFetch('/api/admin/llm-config/test', { method: 'POST', body: req.body ?? {} }, reply),
  );

  // --- 世界级 LLM 策略（llm-policy.json）：编辑器后端直读写活动世界文件（配置范式，社交站不经手）；模拟器 fs watch 即热载。 ---

  app.get(
    '/api/llm-policy',
    { schema: { tags: ['llm'], summary: '读活动世界的 LLM 策略覆盖（llm-policy.json；无文件=空对象，全跟随全局）', operationId: 'getLlmPolicy' } },
    async (_req, reply) => {
      const id = await requireWorld(reply);
      if (!id) return reply;
      return readLlmPolicy(DATA_DIR, id);
    },
  );

  app.put<{ Body: unknown }>(
    '/api/llm-policy',
    { schema: { tags: ['llm'], summary: '写活动世界的 LLM 策略覆盖（整文件替换，规范化落盘；模拟器自动热载）', operationId: 'putLlmPolicy' } },
    async (req, reply) => {
      const id = await requireWorld(reply);
      if (!id) return reply;
      return writeLlmPolicy(DATA_DIR, id, req.body);
    },
  );

  // --- Agent 提示词作者覆盖（agent-prompts.json）：schema 代理模拟器；两层文件编辑器后端直读写，模拟器重读热载。 ---

  app.post<{ Body: unknown }>(
    '/api/agent-prompts/schema',
    { schema: { tags: ['prompt'], summary: '六个 agent 上下文块结构 + 内置默认（代理模拟器）', operationId: 'getAgentPromptsSchema' } },
    (_req, reply) => proxySim('/agent-prompts/schema', {}, reply),
  );

  app.get<{ Querystring: { layer?: string } }>(
    '/api/agent-prompts',
    { schema: { tags: ['prompt'], summary: '读某层 agent 提示词覆盖（layer=global|world）', operationId: 'getAgentPrompts' } },
    async (req, reply) => {
      const layer = (req.query.layer === 'world' ? 'world' : 'global') as AgentPromptLayer;
      if (layer === 'world') {
        const id = await requireWorld(reply);
        if (!id) return reply;
        return readAgentPrompts(DATA_DIR, 'world', id);
      }
      return readAgentPrompts(DATA_DIR, 'global');
    },
  );

  app.put<{ Querystring: { layer?: string }; Body: unknown }>(
    '/api/agent-prompts',
    { schema: { tags: ['prompt'], summary: '写某层 agent 提示词覆盖（整文件替换；模拟器重读热载）', operationId: 'putAgentPrompts' } },
    async (req, reply) => {
      const layer = (req.query.layer === 'world' ? 'world' : 'global') as AgentPromptLayer;
      if (layer === 'world') {
        const id = await requireWorld(reply);
        if (!id) return reply;
        return writeAgentPrompts(DATA_DIR, 'world', id, req.body);
      }
      return writeAgentPrompts(DATA_DIR, 'global', undefined, req.body);
    },
  );

  // --- 关系档（对指定某人，三层顺位最高层）：npcs/<handle>/relations/<对方handle>.json ---

  app.get<{ Params: { handle: string } }>(
    '/api/relations/:handle',
    { schema: { tags: ['persona'], summary: '读某 NPC 的全部指定对象关系档', operationId: 'getRelations' } },
    async (req, reply) => {
      const id = await requireWorld(reply);
      if (!id) return reply;
      return readRelations(DATA_DIR, id, req.params.handle);
    },
  );

  app.put<{ Params: { handle: string; target: string }; Body: Record<string, unknown> }>(
    '/api/relations/:handle/:target',
    { schema: { tags: ['persona'], summary: '写某 NPC 对某对象的关系档（空=删除）', operationId: 'putRelation' } },
    async (req, reply) => {
      const id = await requireWorld(reply);
      if (!id) return reply;
      return writeRelation(DATA_DIR, id, req.params.handle, req.params.target, (req.body ?? {}) as never);
    },
  );

  // --- 变量面板（docs/m5-variable-cards.md）：全局出厂卡（仓库管理，只读）+ 世界卡（自建/对出厂卡的世界级重写，可写）
  //     + 世界级补充说明 + 角色变量文件（重写 + 私有卡）。写入过服务端落盘校验，原子落盘，模拟器 fs watch 即热载。 ---

  app.get(
    '/api/variables',
    { schema: { tags: ['variables'], summary: '读变量面板（全局出厂卡 + 活动世界卡两层 + 两级补充说明）', operationId: 'getVariables' } },
    async (_req, reply) => {
      const id = await requireWorld(reply);
      if (!id) return reply;
      return readVariables(DATA_DIR, id);
    },
  );

  app.put<{ Params: { key: string }; Body: VariableCard }>(
    '/api/variables/:key',
    { schema: { tags: ['variables'], summary: '写世界卡（自建/对出厂卡的世界级重写；过校验）', operationId: 'putVariable' } },
    async (req, reply) => {
      const id = await requireWorld(reply);
      if (!id) return reply;
      try {
        return await writeWorldVariable(DATA_DIR, id, req.params.key, req.body ?? ({} as VariableCard));
      } catch (err) {
        return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
      }
    },
  );

  app.delete<{ Params: { key: string } }>(
    '/api/variables/:key',
    { schema: { tags: ['variables'], summary: '删世界卡（自建卡消失/对出厂卡的重写回落全局）', operationId: 'deleteVariable' } },
    async (req, reply) => {
      const id = await requireWorld(reply);
      if (!id) return reply;
      return deleteWorldVariable(DATA_DIR, id, req.params.key);
    },
  );

  app.get(
    '/api/variables-extra',
    { schema: { tags: ['variables'], summary: '读世界级补充说明（variables/_extra.json，含全局回落）', operationId: 'getVariablesExtra' } },
    async (_req, reply) => {
      const id = await requireWorld(reply);
      if (!id) return reply;
      return { extra: (await readVariables(DATA_DIR, id)).extra };
    },
  );

  app.put<{ Body: { extra?: string } }>(
    '/api/variables-extra',
    { schema: { tags: ['variables'], summary: '写世界级补充说明（variables/_extra.json，整文件替换）', operationId: 'putVariablesExtra' } },
    async (req, reply) => {
      const id = await requireWorld(reply);
      if (!id) return reply;
      return writeVariablesExtra(DATA_DIR, id, req.body?.extra ?? '');
    },
  );

  app.get(
    '/api/npc-variables',
    { schema: { tags: ['variables'], summary: '读全部角色的变量文件（handle → 文件；「按角色定制」总览）', operationId: 'listNpcVariables' } },
    async (_req, reply) => {
      const id = await requireWorld(reply);
      if (!id) return reply;
      return readAllNpcVariables(DATA_DIR, id);
    },
  );

  app.get<{ Params: { handle: string } }>(
    '/api/npc-variables/:handle',
    { schema: { tags: ['variables'], summary: '读某角色变量文件（重写 + 私有卡 + 角色级补充说明）', operationId: 'getNpcVariables' } },
    async (req, reply) => {
      const id = await requireWorld(reply);
      if (!id) return reply;
      return readNpcVariables(DATA_DIR, id, req.params.handle);
    },
  );

  app.put<{ Params: { handle: string }; Body: CharacterVariablesFile }>(
    '/api/npc-variables/:handle',
    { schema: { tags: ['variables'], summary: '写某角色变量文件（整文件替换；过校验；空节剥除）', operationId: 'putNpcVariables' } },
    async (req, reply) => {
      const id = await requireWorld(reply);
      if (!id) return reply;
      try {
        return await writeNpcVariables(DATA_DIR, id, req.params.handle, req.body ?? {});
      } catch (err) {
        return reply.code(400).send({ error: err instanceof Error ? err.message : String(err) });
      }
    },
  );

  // --- NPC 身份层（头像/横幅/简介/认证）：经 login-as 票据以该账号身份改资料（PATCH /api/users/me）。 ---
  // 身份资料的“读”复用已有 GET /api/users/:handle（公开，返回 avatarUrl/bannerUrl/bio/verified 等）。
  app.patch<{ Params: { userId: string }; Body: unknown }>(
    '/api/npc/:userId/identity',
    { schema: { tags: ['npc'], summary: '改 NPC 身份资料（经 login-as → PATCH users/me）', operationId: 'patchNpcIdentity' } },
    (req, reply) => userFetch(Number(req.params.userId), '/api/users/me', { method: 'PATCH', body: req.body ?? {} }, reply),
  );

  // --- NPC 媒体库（owner = 该账号）：列 / 搜图 / 外链入库 / 本地上传，全经 login-as 票据。 ---
  app.get<{ Params: { userId: string }; Querystring: { cursor?: string; limit?: string } }>(
    '/api/npc/:userId/media',
    { schema: { tags: ['npc'], summary: '列 NPC 媒体库（经 login-as）', operationId: 'listNpcMedia' } },
    (req, reply) => {
      const q = new URLSearchParams();
      if (req.query.cursor) q.set('cursor', req.query.cursor);
      if (req.query.limit) q.set('limit', req.query.limit);
      const qs = q.toString();
      return userFetch(Number(req.params.userId), `/api/media/library${qs ? `?${qs}` : ''}`, { method: 'GET' }, reply);
    },
  );

  app.get<{ Params: { userId: string } }>(
    '/api/npc/:userId/media-search/sources',
    { schema: { tags: ['npc'], summary: '搜图源列表（经 login-as）', operationId: 'npcMediaSearchSources' } },
    (req, reply) => userFetch(Number(req.params.userId), '/api/media-search/sources', { method: 'GET' }, reply),
  );

  app.get<{ Params: { userId: string }; Querystring: { q?: string; source?: string; rating?: string } }>(
    '/api/npc/:userId/media-search',
    { schema: { tags: ['npc'], summary: '搜图（经 login-as 调媒体搜索）', operationId: 'npcMediaSearch' } },
    (req, reply) => {
      const q = new URLSearchParams();
      if (req.query.q) q.set('q', req.query.q);
      if (req.query.source) q.set('source', req.query.source);
      if (req.query.rating) q.set('rating', req.query.rating);
      return userFetch(Number(req.params.userId), `/api/media-search?${q.toString()}`, { method: 'GET' }, reply);
    },
  );

  app.post<{ Params: { userId: string }; Body: { url?: string; source?: string } }>(
    '/api/npc/:userId/media/from-url',
    { schema: { tags: ['npc'], summary: '外链入库到 NPC 媒体库（经 login-as）', operationId: 'npcMediaFromUrl' } },
    (req, reply) => userFetch(Number(req.params.userId), '/api/media/from-url', { method: 'POST', body: req.body ?? {} }, reply),
  );

  app.patch<{ Params: { userId: string; mediaId: string }; Body: { alt?: string } }>(
    '/api/npc/:userId/media/:mediaId/alt',
    { schema: { tags: ['npc'], summary: '写媒体替代文字（经 login-as）', operationId: 'patchNpcMediaAlt' } },
    (req, reply) =>
      userFetch(
        Number(req.params.userId),
        `/api/media/${Number(req.params.mediaId)}/alt`,
        { method: 'PATCH', body: { alt: req.body?.alt ?? '' } },
        reply,
      ),
  );

  // 本地图片上传：renderer POST 裸字节（application/octet-stream），后端转成 multipart 以该账号身份发社交站。
  app.post<{ Params: { userId: string }; Querystring: { filename?: string; mime?: string }; Body: Buffer }>(
    '/api/npc/:userId/media/upload',
    { schema: { tags: ['npc'], summary: '本地图片上传到 NPC 媒体库（经 login-as）', operationId: 'npcMediaUpload' } },
    async (req, reply) => {
      const buf = req.body;
      if (!Buffer.isBuffer(buf) || buf.length === 0) {
        reply.status(400);
        return { error: 'empty body' };
      }
      const token = await loginAsToken(Number(req.params.userId));
      if (!token) {
        reply.status(502);
        return { error: 'login-as failed' };
      }
      try {
        const fd = new FormData();
        fd.append('file', new Blob([new Uint8Array(buf)], { type: req.query.mime || 'application/octet-stream' }), req.query.filename || 'upload');
        const res = await fetch(`${SOCIAL_API}/api/media/upload`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
          body: fd,
        });
        reply.status(res.status);
        const text = await res.text();
        return text ? JSON.parse(text) : null;
      } catch {
        reply.status(502);
        return { error: 'social server unreachable' };
      }
    },
  );

  // 媒体文件代理：renderer 不直连社交站，故图片字节经此转发（图片 ≤10MB，整块转发即可）。
  app.get<{ Params: { id: string }; Querystring: { w?: string } }>(
    '/api/media-file/:id',
    { schema: { tags: ['npc'], summary: '媒体文件代理（renderer 显示头像/横幅/图库）', operationId: 'proxyMediaFile' } },
    async (req, reply) => {
      try {
        const res = await fetch(
          `${SOCIAL_API}/api/media/${encodeURIComponent(req.params.id)}/file?w=${encodeURIComponent(req.query.w ?? '')}`,
        );
        reply.status(res.status);
        const ct = res.headers.get('content-type');
        if (ct) reply.header('Content-Type', ct);
        const ab = await res.arrayBuffer();
        return reply.send(Buffer.from(ab));
      } catch {
        reply.status(502);
        return { error: 'social server unreachable' };
      }
    },
  );

  // 搜图缩略图代理（社交站 preview 公开端点；renderer 不直连社交站）。
  app.get<{ Querystring: { url?: string } }>(
    '/api/media-preview',
    { schema: { tags: ['npc'], summary: '搜图缩略图代理', operationId: 'proxyMediaPreview' } },
    async (req, reply) => {
      try {
        const res = await fetch(`${SOCIAL_API}/api/media-search/preview?url=${encodeURIComponent(req.query.url ?? '')}`);
        reply.status(res.status);
        const ct = res.headers.get('content-type');
        if (ct) reply.header('Content-Type', ct);
        const ab = await res.arrayBuffer();
        return reply.send(Buffer.from(ab));
      } catch {
        reply.status(502);
        return { error: 'social server unreachable' };
      }
    },
  );

  // --- NPC 人设RP：编辑器后端直读写世界文件夹 npcs/<handle>/（character.md / fewshot.md / macros.json）。 ---
  app.get<{ Params: { handle: string; doc: string } }>(
    '/api/npc-doc/:handle/:doc',
    { schema: { tags: ['npc'], summary: '读 NPC RP 文档（character / fewshot）', operationId: 'getNpcDoc' } },
    async (req, reply) => {
      const id = await requireWorld(reply);
      if (!id) return reply;
      if (!isNpcDoc(req.params.doc)) {
        reply.status(400);
        return { error: 'bad doc' };
      }
      try {
        return { content: await readNpcDoc(DATA_DIR, id, req.params.handle, req.params.doc) };
      } catch (e) {
        reply.status(400);
        return { error: String(e) };
      }
    },
  );
  app.put<{ Params: { handle: string; doc: string }; Body: { content?: string } }>(
    '/api/npc-doc/:handle/:doc',
    { schema: { tags: ['npc'], summary: '写 NPC RP 文档（character / fewshot）', operationId: 'putNpcDoc' } },
    async (req, reply) => {
      const id = await requireWorld(reply);
      if (!id) return reply;
      if (!isNpcDoc(req.params.doc)) {
        reply.status(400);
        return { error: 'bad doc' };
      }
      try {
        await writeNpcDoc(DATA_DIR, id, req.params.handle, req.params.doc, req.body?.content ?? '');
        return { ok: true };
      } catch (e) {
        reply.status(400);
        return { error: String(e) };
      }
    },
  );
  // 例帖库（结构化行，设计 m5-agent-prompt-defaults §3）：读 json 优先/旧 yaml 回落，写恒 json。
  app.get<{ Params: { handle: string } }>(
    '/api/npc-fewshot/:handle',
    { schema: { tags: ['npc'], summary: '读 NPC 例帖库（结构化行；json 优先、旧 yaml 回落）', operationId: 'getNpcFewshot' } },
    async (req, reply) => {
      const id = await requireWorld(reply);
      if (!id) return reply;
      try {
        return { rows: await readNpcFewshot(DATA_DIR, id, req.params.handle) };
      } catch (e) {
        reply.status(400);
        return { error: String(e) };
      }
    },
  );
  app.put<{ Params: { handle: string }; Body: { rows?: unknown } }>(
    '/api/npc-fewshot/:handle',
    { schema: { tags: ['npc'], summary: '写 NPC 例帖库（fewshot.json）', operationId: 'putNpcFewshot' } },
    async (req, reply) => {
      const id = await requireWorld(reply);
      if (!id) return reply;
      if (!Array.isArray(req.body?.rows)) {
        reply.status(400);
        return { error: 'rows 须为数组' };
      }
      try {
        await writeNpcFewshot(DATA_DIR, id, req.params.handle, req.body.rows as never);
        return { ok: true };
      } catch (e) {
        reply.status(400);
        return { error: String(e) };
      }
    },
  );
  app.get<{ Params: { handle: string } }>(
    '/api/npc-macros/:handle',
    { schema: { tags: ['npc'], summary: '读 NPC 自定义宏表', operationId: 'getNpcMacros' } },
    async (req, reply) => {
      const id = await requireWorld(reply);
      if (!id) return reply;
      try {
        return { macros: await readNpcMacros(DATA_DIR, id, req.params.handle) };
      } catch (e) {
        reply.status(400);
        return { error: String(e) };
      }
    },
  );
  app.put<{ Params: { handle: string }; Body: { macros?: Record<string, string> } }>(
    '/api/npc-macros/:handle',
    { schema: { tags: ['npc'], summary: '写 NPC 自定义宏表', operationId: 'putNpcMacros' } },
    async (req, reply) => {
      const id = await requireWorld(reply);
      if (!id) return reply;
      try {
        await writeNpcMacros(DATA_DIR, id, req.params.handle, req.body?.macros ?? {});
        return { ok: true };
      } catch (e) {
        reply.status(400);
        return { error: String(e) };
      }
    },
  );

  return app;
}
