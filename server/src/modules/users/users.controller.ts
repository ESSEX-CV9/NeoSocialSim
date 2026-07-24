import type { UpdateProfileRequest } from '@socialsim/shared';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { viewerIdOf } from '../../core/auth/auth-guard.js';
import type { UsersService } from './users.service.js';

export class UsersController {
  constructor(private readonly service: UsersService) {}

  // 取当前登录用户完整档案（编辑器「进去玩」交接、多账号恢复等只握 token 的场景用）。
  me = async (req: FastifyRequest, reply: FastifyReply) => {
    reply.send({ user: this.service.getProfileById(req.user.sub, req.user.sub) });
  };

  getByHandle = async (req: FastifyRequest<{ Params: { handle: string } }>, reply: FastifyReply) => {
    reply.send({ user: this.service.getProfileByHandle(req.params.handle, viewerIdOf(req)) });
  };

  suggested = async (req: FastifyRequest, reply: FastifyReply) => {
    reply.send({ users: this.service.suggested(viewerIdOf(req)) });
  };

  list = async (
    req: FastifyRequest<{ Querystring: { cursor?: string; limit?: number } }>,
    reply: FastifyReply,
  ) => {
    reply.send(this.service.listAll(req.query.cursor, req.query.limit));
  };

  updateMe = async (req: FastifyRequest<{ Body: UpdateProfileRequest }>, reply: FastifyReply) => {
    reply.send({ user: this.service.updateMe(req.user.sub, req.body) });
  };
}
