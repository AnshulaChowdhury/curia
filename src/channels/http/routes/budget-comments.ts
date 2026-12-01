// budget-comments.ts — comments on the budget's month grid, and the owner's answer to ones proposed in a chat (ADR-078).
//
//   GET    /api/budget/comments                          — every comment on a month or an open category
//   POST   /api/budget/comments                          — {categoryId?, month?, text}: the owner's comment
//   DELETE /api/budget/comments/:id                      — delete one
//   GET    /api/budget/comment-proposals?conversationId= — the proposal waiting in that chat, or null, and the
//                                                          categories its comments can be put on
//   PATCH  /api/budget/comment-proposals/:id             — {conversationId, index, categoryId}: put one comment on that
//                                                          category (null: the one proposed)
//   POST   /api/budget/comment-proposals/:id/apply       — {conversationId}: add every comment, or none
//   POST   /api/budget/comment-proposals/:id/discard     — {conversationId}: drop it
//
// Every route needs the signed-in owner. This is the only way a proposal is applied: no agent or tool can reach it.

import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Logger } from '../../../logger.js';
import { BudgetError } from '../../../budget/budget-store.js';
import type { CommentStore } from '../../../budget/comment-store.js';
import { isConversationId } from '../../../budget/sheet-store.js';
import { assertSecret, type SessionStore } from '../session-auth.js';
import { isUuid } from '../../../util/uuid.js';

export interface BudgetCommentRouteOptions {
  logger: Logger;
  comments: Pick<CommentStore, 'list' | 'add' | 'remove' | 'pending' | 'apply' | 'discard' | 'setCategory' | 'categoryChoices'>;
  webAppBootstrapSecret: string | undefined;
  sessions: SessionStore;
}

export async function budgetCommentRoutes(app: FastifyInstance, options: BudgetCommentRouteOptions): Promise<void> {
  const { logger, comments, webAppBootstrapSecret, sessions } = options;
  const RATE = { bodyLimit: 8 * 1024, config: { rateLimit: { max: 120, timeWindow: '1 minute' } } };
  const owner = (request: Parameters<typeof assertSecret>[0], reply: FastifyReply): boolean => assertSecret(request, reply, webAppBootstrapSecret, sessions);
  const noStore = (reply: FastifyReply) => reply.header('Cache-Control', 'no-store');
  const fail = (reply: FastifyReply, err: unknown) => {
    if (err instanceof BudgetError) {
      return reply.status(err.kind === 'not_found' ? 404 : err.kind === 'conflict' ? 409 : 400).send({ error: err.message });
    }
    logger.error({ err }, 'budget comments: call failed');
    return reply.status(500).send({ error: 'Internal error' });
  };

  // The card still works without the other categories, so a failure there costs only the choice.
  const shown = async <T>(proposal: T | null) => {
    if (!proposal) return { proposal: null, categories: [] };
    const categories = await comments.categoryChoices().catch((err: unknown) => { logger.error({ err }, 'budget comments: categories failed'); return []; });
    return { proposal, categories };
  };

  app.get('/api/budget/comments', RATE, async (request, reply) => {
    if (!owner(request, reply)) return reply;
    try {
      return noStore(reply).send({ comments: await comments.list() });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<{ Body: Record<string, unknown> | undefined }>('/api/budget/comments', RATE, async (request, reply) => {
    if (!owner(request, reply)) return reply;
    const { categoryId, month, text } = request.body ?? {};
    try {
      return noStore(reply).status(201).send({ comment: await comments.add({ categoryId, month, text }) });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.delete<{ Params: { id: string } }>('/api/budget/comments/:id', RATE, async (request, reply) => {
    if (!owner(request, reply)) return reply;
    if (!isUuid(request.params.id)) return reply.status(400).send({ error: 'A comment id is required' });
    try {
      await comments.remove(request.params.id);
      return noStore(reply).send({ ok: true });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.get<{ Querystring: { conversationId?: string } }>('/api/budget/comment-proposals', RATE, async (request, reply) => {
    if (!owner(request, reply)) return reply;
    const id = request.query.conversationId;
    if (!isConversationId(id)) return reply.status(400).send({ error: 'conversationId is required' });
    try {
      return noStore(reply).send(await shown(await comments.pending(id)));
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.patch<{ Params: { id: string }; Body: Record<string, unknown> | undefined }>('/api/budget/comment-proposals/:id', RATE, async (request, reply) => {
    if (!owner(request, reply)) return reply;
    const { conversationId, index, categoryId } = request.body ?? {};
    if (!isUuid(request.params.id) || !isConversationId(conversationId)) return reply.status(400).send({ error: 'A proposal id and conversationId are required' });
    try {
      return noStore(reply).send(await shown(await comments.setCategory(request.params.id, conversationId, index, categoryId)));
    } catch (err) {
      return fail(reply, err);
    }
  });

  for (const action of ['apply', 'discard'] as const) {
    app.post<{ Params: { id: string }; Body: { conversationId?: unknown } | undefined }>(`/api/budget/comment-proposals/:id/${action}`, RATE, async (request, reply) => {
      if (!owner(request, reply)) return reply;
      const conversationId = request.body?.conversationId;
      if (!isUuid(request.params.id) || !isConversationId(conversationId)) return reply.status(400).send({ error: 'A proposal id and conversationId are required' });
      try {
        if (action === 'discard') {
          await comments.discard(request.params.id, conversationId);
          return noStore(reply).send({ ok: true });
        }
        const done = await comments.apply(request.params.id, conversationId);
        logger.info(done, 'budget comment proposal applied by the owner');
        return noStore(reply).send({ ok: true, ...done });
      } catch (err) {
        return fail(reply, err);
      }
    });
  }
}
