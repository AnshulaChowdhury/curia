// ventures-issues.ts — a business's issues list (ADR-088). The owner's console only.
//
//   GET   /api/ventures/nodes/:id/issues         — open issues in rank order, and those solved or dropped in the last three months
//   POST  /api/ventures/nodes/:id/issues         — {title, horizon?, detail?, raisedBy?}
//   PATCH /api/ventures/issues/:issueId          — any of title, horizon, detail, rootCause, discussion, solution, raisedBy, status
//   POST  /api/ventures/issues/:issueId/move     — {direction: 'up' | 'down'}: the open issues, after the move
//   POST  /api/ventures/issues/:issueId/escalate — hand it up to the business above
//   POST  /api/ventures/issues/:issueId/todos    — {title, owner, dueOn?, description?}: a to-do made from the issue
//
// Every route needs the signed-in owner. A to-do made here is manual-only (ADR-086): nothing wakes or runs it.

import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Logger } from '../../../logger.js';
import type { IssueStore } from '../../../ventures/issue-store.js';
import type { TractionStore } from '../../../ventures/traction-store.js';
import { VentureError } from '../../../ventures/venture-error.js';
import { assertSecret, type SessionStore } from '../session-auth.js';
import { isUuid } from '../../../util/uuid.js';

export interface VentureIssueRouteOptions {
  logger: Logger;
  issues: Pick<IssueStore, 'list' | 'create' | 'update' | 'move' | 'escalate'>;
  traction: Pick<TractionStore, 'createTask'>;
  webAppBootstrapSecret: string | undefined;
  sessions: SessionStore;
}

type Body = Record<string, unknown> | undefined;

export async function ventureIssueRoutes(app: FastifyInstance, options: VentureIssueRouteOptions): Promise<void> {
  const { logger, issues, traction, webAppBootstrapSecret, sessions } = options;
  const RATE = { bodyLimit: 16 * 1024, config: { rateLimit: { max: 120, timeWindow: '1 minute' } } };
  const owner = (request: Parameters<typeof assertSecret>[0], reply: FastifyReply): boolean => assertSecret(request, reply, webAppBootstrapSecret, sessions);
  const noStore = (reply: FastifyReply) => reply.header('Cache-Control', 'no-store');
  const fail = (reply: FastifyReply, err: unknown) => {
    if (err instanceof VentureError) {
      return reply.status(err.kind === 'not_found' ? 404 : err.kind === 'conflict' ? 409 : 400).send({ error: err.message });
    }
    logger.error({ err }, 'ventures issues: call failed');
    return reply.status(500).send({ error: 'Internal error' });
  };
  const needId = (reply: FastifyReply, id: string, what: string): boolean => {
    if (isUuid(id)) return true;
    reply.status(400).send({ error: `A ${what} id is required` });
    return false;
  };
  /** Only the fields named are passed on, and only those sent, so the store can tell an absent field from null. */
  const pick = (body: Body, fields: readonly string[]): Record<string, unknown> =>
    Object.fromEntries(fields.flatMap(f => (body !== undefined && body[f] !== undefined ? [[f, body[f]]] : [])));
  const ISSUE = ['title', 'horizon', 'detail', 'rootCause', 'discussion', 'solution', 'raisedBy', 'status'] as const;
  const TASK = ['title', 'description', 'owner', 'dueOn'] as const;

  app.get<{ Params: { id: string } }>('/api/ventures/nodes/:id/issues', RATE, async (request, reply) => {
    if (!owner(request, reply) || !needId(reply, request.params.id, 'business')) return reply;
    try {
      return noStore(reply).send({ issues: await issues.list(request.params.id) });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<{ Params: { id: string }; Body: Body }>('/api/ventures/nodes/:id/issues', RATE, async (request, reply) => {
    if (!owner(request, reply) || !needId(reply, request.params.id, 'business')) return reply;
    try {
      return noStore(reply).status(201).send({ issue: await issues.create(request.params.id, pick(request.body, ['title', 'horizon', 'detail', 'raisedBy'])) });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.patch<{ Params: { issueId: string }; Body: Body }>('/api/ventures/issues/:issueId', RATE, async (request, reply) => {
    if (!owner(request, reply) || !needId(reply, request.params.issueId, 'issue')) return reply;
    try {
      return noStore(reply).send({ issue: await issues.update(request.params.issueId, pick(request.body, ISSUE)) });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<{ Params: { issueId: string }; Body: Body }>('/api/ventures/issues/:issueId/move', RATE, async (request, reply) => {
    if (!owner(request, reply) || !needId(reply, request.params.issueId, 'issue')) return reply;
    try {
      return noStore(reply).send({ issues: await issues.move(request.params.issueId, request.body?.['direction']) });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<{ Params: { issueId: string } }>('/api/ventures/issues/:issueId/escalate', RATE, async (request, reply) => {
    if (!owner(request, reply) || !needId(reply, request.params.issueId, 'issue')) return reply;
    try {
      const issue = await issues.escalate(request.params.issueId);
      logger.info({ issueId: issue.id, nodeId: issue.nodeId }, 'issue escalated by the owner');
      return noStore(reply).send({ issue });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<{ Params: { issueId: string }; Body: Body }>('/api/ventures/issues/:issueId/todos', RATE, async (request, reply) => {
    if (!owner(request, reply) || !needId(reply, request.params.issueId, 'issue')) return reply;
    try {
      return noStore(reply).status(201).send({ task: await traction.createTask({ issueId: request.params.issueId }, pick(request.body, TASK)) });
    } catch (err) {
      return fail(reply, err);
    }
  });
}
