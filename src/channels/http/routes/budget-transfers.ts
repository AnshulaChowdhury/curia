// budget-transfers.ts — transfers between the owner's accounts and the accounts that count as savings, owner only.
//
//   GET    /api/budget/transfers?month=                       — { accounts[], suggestions[] }: for what is waiting for a
//                                                              category, in one month or (without month) all of them
//   GET    /api/budget/transactions/:id/transfer-matches?account= — { matches[] }: rows that could be the other side
//   PUT    /api/budget/transactions/:id/transfer              — { account, peerId? }: label it; account null = outside
//   DELETE /api/budget/transactions/:id/transfer              — take the label off both sides
//   POST   /api/budget/transfers                              — { items: [{ id, account, peerId? }] }: label several
//   GET    /api/budget/savings?month=                         — planned against saved, for a month and its year so far
//   GET    /api/budget/savings-accounts                       — { accounts[] }: each with the category it counts towards
//   PUT    /api/budget/savings-accounts                       — { account, categoryId, insideOnly? }; categoryId null = none
//
// Nothing here is reachable by an agent.

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Logger } from '../../../logger.js';
import { BudgetError } from '../../../budget/budget-store.js';
import type { TransferStore } from '../../../budget/transfer-store.js';
import { assertSecret, type SessionStore } from '../session-auth.js';
import { isUuid } from '../../../util/uuid.js';

export interface BudgetTransfersRouteOptions {
  logger: Logger;
  transfers: Pick<TransferStore,
  'accounts' | 'suggestions' | 'matches' | 'label' | 'remove' | 'confirm' | 'progress' | 'savingsAccounts' | 'setSavingsAccount'>;
  webAppBootstrapSecret: string | undefined;
  sessions: SessionStore;
}

type Body = Record<string, unknown>;
type Query = Record<string, string | undefined>;

export async function budgetTransferRoutes(app: FastifyInstance, options: BudgetTransfersRouteOptions): Promise<void> {
  const { logger, transfers, webAppBootstrapSecret, sessions } = options;
  const RATE = { bodyLimit: 128 * 1024, config: { rateLimit: { max: 120, timeWindow: '1 minute' } } };

  /** Runs one owner-only call: the session check, and the id in the path when there is one, come first. */
  const handle = (act: (input: { id: string; body: Body; query: Query }) => Promise<object>) =>
    async (request: FastifyRequest, reply: FastifyReply) => {
      if (!assertSecret(request, reply, webAppBootstrapSecret, sessions)) return reply;
      const id = (request.params as { id?: string }).id;
      if (id !== undefined && !isUuid(id)) return reply.status(400).send({ error: 'Bad id' });
      try {
        const body = (typeof request.body === 'object' && request.body !== null ? request.body : {}) as Body;
        return reply.header('Cache-Control', 'no-store').send(await act({ id: id ?? '', body, query: request.query as Query }));
      } catch (err) {
        if (err instanceof BudgetError) {
          return reply.status(err.kind === 'not_found' ? 404 : err.kind === 'conflict' ? 409 : 400).send({ error: err.message });
        }
        logger.error({ err }, 'budget: transfer call failed');
        return reply.status(500).send({ error: 'Internal error' });
      }
    };
  const ok = { ok: true };

  app.get('/api/budget/transfers', RATE, handle(async ({ query }) => {
    const [accounts, suggestions] = await Promise.all([transfers.accounts(), transfers.suggestions(query['month'])]);
    return { accounts, suggestions };
  }));
  app.post('/api/budget/transfers', RATE, handle(async ({ body }) => ({ labelled: await transfers.confirm(body['items']) })));
  app.get('/api/budget/transactions/:id/transfer-matches', RATE, handle(async ({ id, query }) => ({ matches: await transfers.matches(id, query['account']) })));
  app.put('/api/budget/transactions/:id/transfer', RATE, handle(async ({ id, body }) => { await transfers.label(id, body); return ok; }));
  app.delete('/api/budget/transactions/:id/transfer', RATE, handle(async ({ id }) => { await transfers.remove(id); return ok; }));
  app.get('/api/budget/savings', RATE, handle(async ({ query }) => transfers.progress(query['month'] ?? '')));
  app.get('/api/budget/savings-accounts', RATE, handle(async () => ({ accounts: await transfers.savingsAccounts() })));
  app.put('/api/budget/savings-accounts', RATE, handle(async ({ body }) => { await transfers.setSavingsAccount(body); return ok; }));
}
