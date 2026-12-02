// ventures-traction.ts — a business's goals, rocks, tasks and to-dos (ADR-087). The owner's console only.
//
//   GET   /api/ventures/nodes/:id/traction[?quarter=YYYY-MM-DD&below=1] — goals, the quarter's rocks and their tasks
//   GET   /api/ventures/nodes/:id/todos                                  — the weekly to-dos
//   POST  /api/ventures/nodes/:id/goals                                  — {title, owner, targetDate, doneDefinition?}
//   PATCH /api/ventures/goals/:goalId                                    — any of those, and status
//   POST  /api/ventures/nodes/:id/rocks                                  — {title, owner, quarterStart, dueOn?, goalId?, isCompanyRock?, doneDefinition?}
//   PATCH /api/ventures/rocks/:rockId                                    — any of those but the quarter, and status
//   POST  /api/ventures/rocks/:rockId/carry                              — carry a rock on into the next quarter: {rock, movedTasks}
//   POST  /api/ventures/rocks/:rockId/tasks | /goals/:goalId/tasks | /nodes/:id/todos — {title, owner, dueOn?, description?}
//   PATCH /api/ventures/tasks/:taskId                                    — {title?, description?, owner?, dueOn?, status?}
//
// Every route needs the signed-in owner. The tasks made here are manual-only (ADR-086): nothing wakes or runs them.

import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Logger } from '../../../logger.js';
import type { TractionStore } from '../../../ventures/traction-store.js';
import { VentureError } from '../../../ventures/venture-error.js';
import { assertSecret, type SessionStore } from '../session-auth.js';
import { isUuid } from '../../../util/uuid.js';

export interface VentureTractionRouteOptions {
  logger: Logger;
  traction: Pick<TractionStore, 'traction' | 'todos' | 'createGoal' | 'updateGoal' | 'createRock' | 'updateRock' | 'carryRock' | 'createTask' | 'updateTask'>;
  webAppBootstrapSecret: string | undefined;
  sessions: SessionStore;
}

type Body = Record<string, unknown> | undefined;

export async function ventureTractionRoutes(app: FastifyInstance, options: VentureTractionRouteOptions): Promise<void> {
  const { logger, traction, webAppBootstrapSecret, sessions } = options;
  const RATE = { bodyLimit: 16 * 1024, config: { rateLimit: { max: 120, timeWindow: '1 minute' } } };
  const owner = (request: Parameters<typeof assertSecret>[0], reply: FastifyReply): boolean => assertSecret(request, reply, webAppBootstrapSecret, sessions);
  const noStore = (reply: FastifyReply) => reply.header('Cache-Control', 'no-store');
  const fail = (reply: FastifyReply, err: unknown) => {
    if (err instanceof VentureError) {
      return reply.status(err.kind === 'not_found' ? 404 : err.kind === 'conflict' ? 409 : 400).send({ error: err.message });
    }
    logger.error({ err }, 'ventures traction: call failed');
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

  const GOAL = ['title', 'doneDefinition', 'owner', 'targetDate', 'status'] as const;
  const ROCK = ['title', 'doneDefinition', 'owner', 'isCompanyRock', 'goalId', 'quarterStart', 'dueOn', 'status'] as const;
  const TASK = ['title', 'description', 'owner', 'dueOn', 'status'] as const;

  app.get<{ Params: { id: string }; Querystring: { quarter?: string; below?: string } }>('/api/ventures/nodes/:id/traction', RATE, async (request, reply) => {
    if (!owner(request, reply) || !needId(reply, request.params.id, 'business')) return reply;
    try {
      return noStore(reply).send(await traction.traction(request.params.id, request.query.quarter, request.query.below === '1'));
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.get<{ Params: { id: string } }>('/api/ventures/nodes/:id/todos', RATE, async (request, reply) => {
    if (!owner(request, reply) || !needId(reply, request.params.id, 'business')) return reply;
    try {
      return noStore(reply).send({ todos: await traction.todos(request.params.id) });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<{ Params: { id: string }; Body: Body }>('/api/ventures/nodes/:id/goals', RATE, async (request, reply) => {
    if (!owner(request, reply) || !needId(reply, request.params.id, 'business')) return reply;
    try {
      return noStore(reply).status(201).send({ goal: await traction.createGoal(request.params.id, pick(request.body, GOAL)) });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.patch<{ Params: { goalId: string }; Body: Body }>('/api/ventures/goals/:goalId', RATE, async (request, reply) => {
    if (!owner(request, reply) || !needId(reply, request.params.goalId, 'goal')) return reply;
    try {
      return noStore(reply).send({ goal: await traction.updateGoal(request.params.goalId, pick(request.body, GOAL)) });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<{ Params: { id: string }; Body: Body }>('/api/ventures/nodes/:id/rocks', RATE, async (request, reply) => {
    if (!owner(request, reply) || !needId(reply, request.params.id, 'business')) return reply;
    try {
      return noStore(reply).status(201).send({ rock: await traction.createRock(request.params.id, pick(request.body, ROCK)) });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.patch<{ Params: { rockId: string }; Body: Body }>('/api/ventures/rocks/:rockId', RATE, async (request, reply) => {
    if (!owner(request, reply) || !needId(reply, request.params.rockId, 'rock')) return reply;
    try {
      return noStore(reply).send({ rock: await traction.updateRock(request.params.rockId, pick(request.body, ROCK)) });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<{ Params: { rockId: string } }>('/api/ventures/rocks/:rockId/carry', RATE, async (request, reply) => {
    if (!owner(request, reply) || !needId(reply, request.params.rockId, 'rock')) return reply;
    try {
      return noStore(reply).status(201).send(await traction.carryRock(request.params.rockId));
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<{ Params: { rockId: string }; Body: Body }>('/api/ventures/rocks/:rockId/tasks', RATE, async (request, reply) => {
    if (!owner(request, reply) || !needId(reply, request.params.rockId, 'rock')) return reply;
    try {
      return noStore(reply).status(201).send({ task: await traction.createTask({ rockId: request.params.rockId }, pick(request.body, TASK)) });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<{ Params: { goalId: string }; Body: Body }>('/api/ventures/goals/:goalId/tasks', RATE, async (request, reply) => {
    if (!owner(request, reply) || !needId(reply, request.params.goalId, 'goal')) return reply;
    try {
      return noStore(reply).status(201).send({ task: await traction.createTask({ goalId: request.params.goalId }, pick(request.body, TASK)) });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<{ Params: { id: string }; Body: Body }>('/api/ventures/nodes/:id/todos', RATE, async (request, reply) => {
    if (!owner(request, reply) || !needId(reply, request.params.id, 'business')) return reply;
    try {
      return noStore(reply).status(201).send({ task: await traction.createTask({ todoNodeId: request.params.id }, pick(request.body, TASK)) });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.patch<{ Params: { taskId: string }; Body: Body }>('/api/ventures/tasks/:taskId', RATE, async (request, reply) => {
    if (!owner(request, reply) || !needId(reply, request.params.taskId, 'task')) return reply;
    try {
      return noStore(reply).send({ task: await traction.updateTask(request.params.taskId, pick(request.body, TASK)) });
    } catch (err) {
      return fail(reply, err);
    }
  });
}
