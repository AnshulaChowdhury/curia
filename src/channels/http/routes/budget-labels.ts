// budget-labels.ts — the owner's labels for accounts and budget categories, owner only.
//
//   GET    /api/budget/labels                 — { labels[] }: each with how many accounts and categories carry it
//   POST   /api/budget/labels                 — { name }: make one
//   PATCH  /api/budget/labels/:id             — { name }: rename it
//   DELETE /api/budget/labels/:id             — remove it; what carried it is left without a label
//   GET    /api/budget/account-labels         — { accounts[] }: every bank, file-imported and hand-kept account
//   PUT    /api/budget/account-labels         — { account, labelId }: label a bank or file-imported account by name
//   PUT    /api/budget/accounts/:id/label     — { labelId }: label a hand-kept asset or debt
//   PUT    /api/budget/categories/:id/label   — { labelId }: label a category, archived or not
//
// A null labelId takes the label off. Nothing here is reachable by an agent.

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Logger } from '../../../logger.js';
import { BudgetError } from '../../../budget/budget-store.js';
import type { LabelStore } from '../../../budget/label-store.js';
import { assertSecret, type SessionStore } from '../session-auth.js';
import { isUuid } from '../../../util/uuid.js';

export interface BudgetLabelsRouteOptions {
  logger: Logger;
  labels: Pick<LabelStore, 'list' | 'create' | 'rename' | 'delete' | 'accounts' | 'setAccountLabel' | 'setEntryLabel' | 'setCategoryLabel'>;
  webAppBootstrapSecret: string | undefined;
  sessions: SessionStore;
}

type Body = Record<string, unknown> | undefined;

export async function budgetLabelsRoutes(app: FastifyInstance, options: BudgetLabelsRouteOptions): Promise<void> {
  const { logger, labels, webAppBootstrapSecret, sessions } = options;
  const RATE = { bodyLimit: 8 * 1024, config: { rateLimit: { max: 120, timeWindow: '1 minute' } } };

  /** Runs one owner-only call: the session check, and the id in the path when there is one, come first. */
  const handle = (status: number, act: (id: string, body: Body) => Promise<object>) =>
    async (request: FastifyRequest, reply: FastifyReply) => {
      if (!assertSecret(request, reply, webAppBootstrapSecret, sessions)) return reply;
      const id = (request.params as { id?: string }).id;
      if (id !== undefined && !isUuid(id)) return reply.status(400).send({ error: 'Bad id' });
      try {
        return reply.header('Cache-Control', 'no-store').status(status).send(await act(id ?? '', request.body as Body));
      } catch (err) {
        if (err instanceof BudgetError) {
          return reply.status(err.kind === 'not_found' ? 404 : err.kind === 'conflict' ? 409 : 400).send({ error: err.message });
        }
        logger.error({ err }, 'budget: label call failed');
        return reply.status(500).send({ error: 'Internal error' });
      }
    };
  const ok = { ok: true };

  app.get('/api/budget/labels', RATE, handle(200, async () => ({ labels: await labels.list() })));
  app.post('/api/budget/labels', RATE, handle(201, async (_id, body) => ({ label: await labels.create(body?.['name']) })));
  app.patch('/api/budget/labels/:id', RATE, handle(200, async (id, body) => ({ label: await labels.rename(id, body?.['name']) })));
  app.delete('/api/budget/labels/:id', RATE, handle(200, async id => { await labels.delete(id); return ok; }));
  app.get('/api/budget/account-labels', RATE, handle(200, async () => ({ accounts: await labels.accounts() })));
  app.put('/api/budget/account-labels', RATE, handle(200, async (_id, body) => { await labels.setAccountLabel(body?.['account'], body?.['labelId']); return ok; }));
  app.put('/api/budget/accounts/:id/label', RATE, handle(200, async (id, body) => { await labels.setEntryLabel(id, body?.['labelId']); return ok; }));
  app.put('/api/budget/categories/:id/label', RATE, handle(200, async (id, body) => { await labels.setCategoryLabel(id, body?.['labelId']); return ok; }));
}
