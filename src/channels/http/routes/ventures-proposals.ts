// ventures-proposals.ts — changes to a business's plan that the assistant proposed in a chat, and the owner's answer (ADR-096).
//
//   GET  /api/ventures/proposals?conversationId=     — the proposal waiting in that chat, or null
//   POST /api/ventures/proposals/:id/apply           — {conversationId}: make every change, or none
//   POST /api/ventures/proposals/:id/discard         — {conversationId}: drop it
//   PATCH /api/ventures/proposals/:id                — {conversationId, exclude?, include?, edits?, settle?, fileKinds?}:
//                                                      the owner's changes on the card, tried out again before kept
//   POST /api/ventures/proposals/:id/save-files      — {conversationId}: keep its files with the business, apply nothing
//
// Every route needs the signed-in owner. This is the only way a proposal is applied: no agent or tool can reach it.

import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Logger } from '../../../logger.js';
import type { VentureProposalStore } from '../../../ventures/assistant/proposal-store.js';
import { VentureError } from '../../../ventures/venture-error.js';
import { isConversationId } from '../../../budget/sheet-store.js';
import { assertSecret, type SessionStore } from '../session-auth.js';
import { isUuid } from '../../../util/uuid.js';

export interface VentureProposalRouteOptions {
  logger: Logger;
  proposals: Pick<VentureProposalStore, 'pending' | 'apply' | 'discard' | 'revise' | 'saveFiles'>;
  webAppBootstrapSecret: string | undefined;
  sessions: SessionStore;
}

export async function ventureProposalRoutes(app: FastifyInstance, options: VentureProposalRouteOptions): Promise<void> {
  const { logger, proposals, webAppBootstrapSecret, sessions } = options;
  const RATE = { bodyLimit: 4 * 1024, config: { rateLimit: { max: 120, timeWindow: '1 minute' } } };
  // A revision can carry edits to many of a proposal's 60 items.
  const REVISE = { bodyLimit: 64 * 1024, config: { rateLimit: { max: 120, timeWindow: '1 minute' } } };
  const owner = (request: Parameters<typeof assertSecret>[0], reply: FastifyReply): boolean => assertSecret(request, reply, webAppBootstrapSecret, sessions);
  const noStore = (reply: FastifyReply) => reply.header('Cache-Control', 'no-store');
  const fail = (reply: FastifyReply, err: unknown) => {
    if (err instanceof VentureError) {
      return reply.status(err.kind === 'not_found' ? 404 : err.kind === 'conflict' ? 409 : 400).send({ error: err.message });
    }
    logger.error({ err }, 'ventures proposals: call failed');
    return reply.status(500).send({ error: 'Internal error' });
  };

  app.get<{ Querystring: { conversationId?: string } }>('/api/ventures/proposals', RATE, async (request, reply) => {
    if (!owner(request, reply)) return reply;
    const id = request.query.conversationId;
    if (!isConversationId(id)) return reply.status(400).send({ error: 'conversationId is required' });
    try {
      return noStore(reply).send({ proposal: await proposals.pending(id) });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.patch<{ Params: { id: string }; Body: Record<string, unknown> | undefined }>('/api/ventures/proposals/:id', REVISE, async (request, reply) => {
    if (!owner(request, reply)) return reply;
    const conversationId = request.body?.['conversationId'];
    if (!isUuid(request.params.id) || !isConversationId(conversationId)) return reply.status(400).send({ error: 'A proposal id and conversationId are required' });
    try {
      return noStore(reply).send(await proposals.revise(request.params.id, conversationId, request.body));
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<{ Params: { id: string }; Body: { conversationId?: unknown } | undefined }>('/api/ventures/proposals/:id/save-files', RATE, async (request, reply) => {
    if (!owner(request, reply)) return reply;
    const conversationId = request.body?.conversationId;
    if (!isUuid(request.params.id) || !isConversationId(conversationId)) return reply.status(400).send({ error: 'A proposal id and conversationId are required' });
    try {
      const done = await proposals.saveFiles(request.params.id, conversationId);
      logger.info({ proposalId: request.params.id, filed: done.filed }, 'venture proposal files kept by the owner');
      return noStore(reply).send({ ok: true, ...done });
    } catch (err) {
      return fail(reply, err);
    }
  });

  for (const action of ['apply', 'discard'] as const) {
    app.post<{ Params: { id: string }; Body: { conversationId?: unknown } | undefined }>(`/api/ventures/proposals/:id/${action}`, RATE, async (request, reply) => {
      if (!owner(request, reply)) return reply;
      const conversationId = request.body?.conversationId;
      if (!isUuid(request.params.id) || !isConversationId(conversationId)) return reply.status(400).send({ error: 'A proposal id and conversationId are required' });
      try {
        if (action === 'discard') {
          await proposals.discard(request.params.id, conversationId);
          return noStore(reply).send({ ok: true });
        }
        const done = await proposals.apply(request.params.id, conversationId);
        logger.info(done, 'venture proposal applied by the owner');
        return noStore(reply).send({ ok: true, ...done });
      } catch (err) {
        return fail(reply, err);
      }
    });
  }
}
