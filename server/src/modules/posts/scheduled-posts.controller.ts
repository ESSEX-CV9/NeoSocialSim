import type { CreateScheduledPostRequest, UpdateScheduledPostRequest } from '@socialsim/shared';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { ScheduledPostsService } from './scheduled-posts.service.js';

export class ScheduledPostsController {
  constructor(private readonly service: ScheduledPostsService) {}

  create = async (req: FastifyRequest<{ Body: CreateScheduledPostRequest }>, reply: FastifyReply) => {
    reply.status(201).send({ scheduled: this.service.create(req.user.sub, req.body) });
  };

  listMine = async (
    req: FastifyRequest<{ Querystring: { status?: 'pending' | 'published' | 'failed' } }>,
    reply: FastifyReply,
  ) => {
    reply.send({ items: this.service.listMine(req.user.sub, req.query.status) });
  };

  update = async (
    req: FastifyRequest<{ Params: { id: number }; Body: UpdateScheduledPostRequest }>,
    reply: FastifyReply,
  ) => {
    reply.send({ scheduled: this.service.update(req.user.sub, req.params.id, req.body) });
  };

  cancel = async (req: FastifyRequest<{ Params: { id: number } }>, reply: FastifyReply) => {
    this.service.cancel(req.user.sub, req.params.id);
    reply.status(204).send();
  };
}
