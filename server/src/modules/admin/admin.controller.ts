import type { FastifyRequest, FastifyReply } from 'fastify';
import type { AdminService } from './admin.service.js';
import type { LoreService } from './lore.service.js';
import type { NpcService, NpcProfile } from './npc.service.js';
import type { SimulatorHeartbeat } from '@socialsim/shared';

export class AdminController {
  constructor(
    private readonly service: AdminService,
    private readonly lore: LoreService,
    private readonly npc: NpcService,
  ) {}

  // --- Posts ---

  createPost = async (
    req: FastifyRequest<{
      Body: { authorId: number; content: string; createdAt?: number; replyToId?: number; quoteOfId?: number };
    }>,
    reply: FastifyReply,
  ) => {
    const result = await this.service.createPost(req.body);
    reply.status(201).send(result);
  };

  bulkFollow = async (
    req: FastifyRequest<{
      Body: { pairs: Array<{ followerId: number; followeeId: number }> };
    }>,
    reply: FastifyReply,
  ) => {
    reply.send(this.service.bulkFollow(req.body.pairs));
  };

  updateCounts = async (
    req: FastifyRequest<{
      Params: { id: string };
      Body: { likeCount?: number; repostCount?: number; replyCount?: number; viewCount?: number };
    }>,
    reply: FastifyReply,
  ) => {
    this.service.updateCounts(Number(req.params.id), req.body);
    reply.send({ ok: true });
  };

  setFollowerCount = async (
    req: FastifyRequest<{ Params: { id: string }; Body: { injected: number } }>,
    reply: FastifyReply,
  ) => {
    this.service.setInjectedFollowerCount(Number(req.params.id), req.body.injected);
    reply.send({ ok: true });
  };

  setPassword = async (
    req: FastifyRequest<{ Params: { id: string }; Body: { password: string } }>,
    reply: FastifyReply,
  ) => {
    this.service.setUserPassword(Number(req.params.id), req.body.password);
    reply.send({ ok: true });
  };

  bulkImport = async (
    req: FastifyRequest<{
      Body: {
        posts?: Array<{ authorId: number; content: string; createdAt?: number; replyToId?: number }>;
        follows?: Array<{ followerId: number; followeeId: number }>;
        counts?: Array<{ postId: number; likeCount?: number; repostCount?: number; viewCount?: number }>;
      };
    }>,
    reply: FastifyReply,
  ) => {
    const result = await this.service.bulkImport(req.body);
    reply.status(201).send(result);
  };

  // --- Lore ---

  listLore = async (_req: FastifyRequest, reply: FastifyReply) => {
    reply.send(this.lore.list());
  };

  searchLore = async (req: FastifyRequest<{ Querystring: { q: string } }>, reply: FastifyReply) => {
    reply.send({ hits: this.lore.search(req.query.q) });
  };

  readLore = async (req: FastifyRequest<{ Params: { '*': string } }>, reply: FastifyReply) => {
    reply.send(this.lore.read(req.params['*']));
  };

  writeLore = async (
    req: FastifyRequest<{ Params: { '*': string }; Body: { content: string } }>,
    reply: FastifyReply,
  ) => {
    this.lore.write(req.params['*'], req.body.content);
    reply.send({ ok: true });
  };

  deleteLore = async (req: FastifyRequest<{ Params: { '*': string } }>, reply: FastifyReply) => {
    this.lore.remove(req.params['*']);
    reply.status(204).send();
  };

  // --- NPC Profiles ---

  listNpcProfiles = async (_req: FastifyRequest, reply: FastifyReply) => {
    reply.send({ profiles: this.npc.list() });
  };

  getNpcProfile = async (req: FastifyRequest<{ Params: { userId: string } }>, reply: FastifyReply) => {
    reply.send(this.npc.get(Number(req.params.userId)));
  };

  upsertNpcProfile = async (
    req: FastifyRequest<{ Params: { userId: string }; Body: Record<string, unknown> }>,
    reply: FastifyReply,
  ) => {
    const profile = this.npc.upsert({ ...req.body, userId: Number(req.params.userId) } as NpcProfile);
    reply.send(profile);
  };

  deleteNpcProfile = async (req: FastifyRequest<{ Params: { userId: string } }>, reply: FastifyReply) => {
    this.npc.remove(Number(req.params.userId));
    reply.status(204).send();
  };

  // --- Topics ---

  listTopics = async (req: FastifyRequest, reply: FastifyReply) => {
    const activeOnly = (req.query as Record<string, string>).active === 'true';
    reply.send({ topics: this.service.listTopics(activeOnly) });
  };

  createTopic = async (
    req: FastifyRequest<{ Body: { title: string; description?: string; heat?: number; tags?: string[] } }>,
    reply: FastifyReply,
  ) => {
    const topic = this.service.createTopic(req.body);
    reply.status(201).send(topic);
  };

  updateTopic = async (
    req: FastifyRequest<{ Params: { id: string }; Body: Record<string, unknown> }>,
    reply: FastifyReply,
  ) => {
    const topic = this.service.updateTopic(Number(req.params.id), req.body as any);
    reply.send(topic);
  };

  deleteTopic = async (
    req: FastifyRequest<{ Params: { id: string } }>,
    reply: FastifyReply,
  ) => {
    this.service.deleteTopic(Number(req.params.id));
    reply.status(204).send();
  };

  // --- Users ---

  listUsers = async (_req: FastifyRequest, reply: FastifyReply) => {
    reply.send({ users: this.service.listUsers() });
  };

  getStats = async (_req: FastifyRequest, reply: FastifyReply) => {
    reply.send(this.service.getStats());
  };

  listMedia = async (
    req: FastifyRequest<{ Querystring: { limit?: number; beforeId?: number; type?: 'image' | 'video'; ownerId?: number } }>,
    reply: FastifyReply,
  ) => {
    reply.send(this.service.listMedia(req.query));
  };

  getGraph = async (_req: FastifyRequest, reply: FastifyReply) => {
    reply.send(this.service.getGraph());
  };

  createUser = async (
    req: FastifyRequest<{ Body: { handle: string; displayName: string; password?: string; isBot?: boolean } }>,
    reply: FastifyReply,
  ) => {
    reply.status(201).send(this.service.createBotUser(req.body));
  };

  loginAs = async (
    req: FastifyRequest<{ Body: { userId: number } }>,
    reply: FastifyReply,
  ) => {
    const claims = this.service.loginClaims(req.body.userId);
    const token = await reply.jwtSign(
      { sub: claims.sub, worldId: claims.worldId, handle: claims.handle },
      { expiresIn: '30d' },
    );
    reply.send({ token, userId: claims.sub, handle: claims.handle, displayName: claims.displayName });
  };

  // --- LLM Config ---

  getLlmConfig = async (_req: FastifyRequest, reply: FastifyReply) => {
    reply.send(this.service.getLlmConfig());
  };

  saveLlmConfig = async (
    req: FastifyRequest<{ Body: Record<string, unknown> }>,
    reply: FastifyReply,
  ) => {
    this.service.saveLlmConfig(req.body as any);
    reply.send({ ok: true });
  };

  fetchModels = async (
    req: FastifyRequest<{ Body: { source: string; apiKey: string; baseUrl?: string; providerId?: string } }>,
    reply: FastifyReply,
  ) => {
    const result = await this.service.fetchModels(req.body.source, req.body.apiKey, req.body.baseUrl, req.body.providerId);
    reply.send(result); // { models, error? }：真实失败原因透传给前端，别一律显示「返回为空」
  };

  testLlm = async (
    req: FastifyRequest<{
      Body: { providerId?: string; dialect?: string; apiKey?: string; baseUrl?: string; headers?: Record<string, string>; model?: string };
    }>,
    reply: FastifyReply,
  ) => {
    reply.send(await this.service.testLlmConnection(req.body));
  };

  getLlmPrices = async (_req: FastifyRequest, reply: FastifyReply) => {
    reply.send(this.service.getLlmPrices());
  };

  getLlmPolicy = async (_req: FastifyRequest, reply: FastifyReply) => {
    reply.send(this.service.getLlmPolicy());
  };

  saveLlmPolicy = async (req: FastifyRequest<{ Body: unknown }>, reply: FastifyReply) => {
    reply.send(this.service.saveLlmPolicy(req.body));
  };

  getLlmUsage = async (req: FastifyRequest<{ Querystring: { days?: string; world?: string } }>, reply: FastifyReply) => {
    reply.send(this.service.getLlmUsage(Number(req.query.days ?? 7) || 7, req.query.world || undefined));
  };

  getLlmUsageSince = async (
    req: FastifyRequest<{ Querystring: { providerId?: string; sinceMs?: string } }>,
    reply: FastifyReply,
  ) => {
    if (!req.query.providerId) return reply.code(400).send({ error: { code: 'VALIDATION', message: 'providerId required' } });
    return reply.send(this.service.getLlmUsageSince(req.query.providerId, Number(req.query.sinceMs ?? 0) || 0));
  };

  // --- Simulator ---

  simulatorStatus = async (_req: FastifyRequest, reply: FastifyReply) => {
    reply.send(this.service.getSimulatorStatus());
  };

  simulatorHeartbeat = async (
    req: FastifyRequest<{ Body: SimulatorHeartbeat }>,
    reply: FastifyReply,
  ) => {
    this.service.recordSimulatorHeartbeat(req.body);
    reply.send({ ok: true });
  };
}
