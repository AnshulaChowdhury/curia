// budget.ts — personal budgeting, owner only.
//
//   GET    /api/budget/categories[?archived=1]      — the categories with their monthly budgets, and the archived ones if asked
//   POST   /api/budget/categories                   — add one
//   PATCH  /api/budget/categories/:id               — rename, change the type, usual budget or rollover
//   PUT    /api/budget/categories/:id/months/:month — one month's own budget ({cents}); null returns to the usual one
//   PUT    /api/budget/categories/:id/months        — the same amount on several months ({months, cents}), all or none
//   GET    /api/budget/plan?from=YYYY-MM&months=N   — what each open category is budgeted, month by month
//   GET    /api/budget/plan?all=1&from=YYYY-MM[&through=YYYY-MM]
//                                                   — every budgeted month, with `from` (the current month) and on to
//                                                     `through`; `projection` is net worth by month if the budget holds
//   POST   /api/budget/categories/:id/archive       — close it to new transactions; the ones it has keep it
//   DELETE /api/budget/categories/:id               — remove it, only when it has no transactions (409 otherwise)
//   GET    /api/budget/summary?month=YYYY-MM        — spent against budget per category, and what needs the owner
//   GET    /api/budget/trend?asOf=YYYY-MM-DD        — money out and in by month, and period-on-period spending
//   GET    /api/budget/transactions                 — filter by month, category, account, needsReview
//   POST   /api/budget/transactions/suggest         — ask the AI for categories now; they arrive as guesses to approve
//   PATCH  /api/budget/transactions/:id             — set or clear one transaction's category; with remember: true,
//                                                     the choice also becomes a rule for its merchant
//   PUT    /api/budget/transactions/:id/split       — {parts: [{categoryId, amountCents, note?}]}: split it across categories
//   DELETE /api/budget/transactions/:id/split       — end the split; it waits for a category again
//   POST   /api/budget/transactions/approve         — {items: [{id, categoryId, remember}]}: approve several at once
//   POST   /api/budget/transactions/bulk-categorise — set or clear the category of up to 500 transactions
//   GET    /api/budget/rules, PUT /api/budget/rules — the categorisation rules, one YAML document; saving applies them
//   POST   /api/budget/imports?name=…&account=…     — a bank file (raw body: .qbo/.ofx, or RBC/Tangerine/CIBC .csv) into transactions
//
// Every route needs the signed-in owner (a failed check answers 401). Nothing here is reachable by an agent, and
// bank text (payee, description) is only ever returned as JSON strings.

import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Logger } from '../../../logger.js';
import { BudgetError, MAX_RULES_BYTES, type BudgetStore } from '../../../budget/budget-store.js';
import type { NetWorthProjector } from '../../../budget/projection.js';
import type { BudgetCategoriser } from '../../../budget/categoriser.js';
import { assertSecret, type SessionStore } from '../session-auth.js';
import { isUuid } from '../../../util/uuid.js';
import { BankFileError, MAX_UPLOAD_BYTES, validateBankFile } from '../../../books/bank-file.js';
import { ImportError, parseBankFile } from '../../../budget/import-parser.js';

export interface BudgetRouteOptions {
  logger: Logger;
  store: Pick<BudgetStore, 'listCategories' | 'createCategory' | 'updateCategory' | 'deleteCategory' | 'archiveCategory' | 'setMonthAmount' | 'setMonthAmounts' | 'plan' | 'planAll' | 'summary' | 'trend' | 'listTransactions' | 'categorise' | 'split' | 'unsplit' | 'approve' | 'getRules' | 'putRules' | 'addTransactions'>;
  /** Asks a model for the categories no rule gives: in the background after an import, and when the owner asks. */
  categoriser?: Pick<BudgetCategoriser, 'request' | 'suggest'>;
  /** Net worth month by month under the budget as it stands, shown beneath the whole-budget grid. */
  projector?: Pick<NetWorthProjector, 'through'>;
  webAppBootstrapSecret: string | undefined;
  sessions: SessionStore;
}

type Body = Record<string, unknown>;

export async function budgetRoutes(app: FastifyInstance, options: BudgetRouteOptions): Promise<void> {
  const { logger, store, projector, categoriser, webAppBootstrapSecret, sessions } = options;
  const RATE = { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } };
  // Room for the largest rules document once it is JSON-escaped.
  const RULES = { bodyLimit: 2 * MAX_RULES_BYTES, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } };
  const owner = (request: Parameters<typeof assertSecret>[0], reply: FastifyReply): boolean => assertSecret(request, reply, webAppBootstrapSecret, sessions);

  const fail = (reply: FastifyReply, err: unknown) => {
    if (err instanceof BudgetError) {
      return reply.status(err.kind === 'not_found' ? 404 : err.kind === 'conflict' ? 409 : 400).send({ error: err.message });
    }
    logger.error({ err }, 'budget: call failed');
    return reply.status(500).send({ error: 'Internal error' });
  };
  const noStore = (reply: FastifyReply) => reply.header('Cache-Control', 'no-store');
  const goodId = (reply: FastifyReply, id: string): boolean => {
    if (isUuid(id)) return true;
    void reply.status(400).send({ error: 'Bad id' });
    return false;
  };

  app.get<{ Querystring: { archived?: string } }>('/api/budget/categories', RATE, async (request, reply) => {
    if (!owner(request, reply)) return reply;
    try {
      return noStore(reply).send({ categories: await store.listCategories({ includeArchived: request.query.archived === '1' }) });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<{ Body: Body }>('/api/budget/categories', RATE, async (request, reply) => {
    if (!owner(request, reply)) return reply;
    try {
      return noStore(reply).status(201).send({ category: await store.createCategory(request.body ?? {}) });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.patch<{ Params: { id: string }; Body: Body }>('/api/budget/categories/:id', RATE, async (request, reply) => {
    if (!owner(request, reply) || !goodId(reply, request.params.id)) return reply;
    try {
      return noStore(reply).send({ category: await store.updateCategory(request.params.id, request.body ?? {}) });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<{ Params: { id: string } }>('/api/budget/categories/:id/archive', RATE, async (request, reply) => {
    if (!owner(request, reply) || !goodId(reply, request.params.id)) return reply;
    try {
      return noStore(reply).send({ category: await store.archiveCategory(request.params.id) });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.delete<{ Params: { id: string } }>('/api/budget/categories/:id', RATE, async (request, reply) => {
    if (!owner(request, reply) || !goodId(reply, request.params.id)) return reply;
    try {
      await store.deleteCategory(request.params.id);
      return noStore(reply).send({ ok: true });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.put<{ Params: { id: string; month: string }; Body: Body }>('/api/budget/categories/:id/months/:month', RATE, async (request, reply) => {
    if (!owner(request, reply) || !goodId(reply, request.params.id)) return reply;
    const cents = request.body?.['cents'];
    if (cents === undefined) return reply.status(400).send({ error: 'cents must be a whole number of cents, or null' });
    try {
      await store.setMonthAmount(request.params.id, request.params.month, cents);
      return noStore(reply).send({ ok: true });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.put<{ Params: { id: string }; Body: Body }>('/api/budget/categories/:id/months', RATE, async (request, reply) => {
    if (!owner(request, reply) || !goodId(reply, request.params.id)) return reply;
    const cents = request.body?.['cents'];
    if (cents === undefined) return reply.status(400).send({ error: 'cents must be a whole number of cents, or null' });
    try {
      await store.setMonthAmounts(request.params.id, request.body?.['months'], cents);
      return noStore(reply).send({ ok: true });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.get<{ Querystring: { from?: string; months?: string; all?: string; through?: string } }>('/api/budget/plan', RATE, async (request, reply) => {
    if (!owner(request, reply)) return reply;
    try {
      const from = request.query.from ?? new Date().toISOString().slice(0, 7);
      if (request.query.all === '1') {
        const plan = await store.planAll(from, request.query.through);
        // The budget is still shown and edited without the figures, so a failure here costs only them.
        const projection = projector ? await projector.through(plan.months[plan.months.length - 1]!).catch((err: unknown) => {
          logger.error({ err }, 'budget: projection failed');
          return null;
        }) : null;
        return noStore(reply).send({ ...plan, projection });
      }
      return noStore(reply).send(await store.plan(from, request.query.months === undefined ? undefined : Number(request.query.months)));
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.get<{ Querystring: { month?: string } }>('/api/budget/summary', RATE, async (request, reply) => {
    if (!owner(request, reply)) return reply;
    try {
      const month = request.query.month ?? new Date().toISOString().slice(0, 7);
      return noStore(reply).send(await store.summary(month));
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.get<{ Querystring: { asOf?: string } }>('/api/budget/trend', RATE, async (request, reply) => {
    if (!owner(request, reply)) return reply;
    try {
      return noStore(reply).send(await store.trend(request.query.asOf ?? new Date().toISOString().slice(0, 10)));
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.get<{ Querystring: { month?: string; categoryId?: string; account?: string; needsReview?: string; limit?: string } }>(
    '/api/budget/transactions', RATE, async (request, reply) => {
      if (!owner(request, reply)) return reply;
      const q = request.query;
      if (q.categoryId !== undefined && !goodId(reply, q.categoryId)) return reply;
      try {
        const limit = q.limit === undefined ? undefined : Number(q.limit);
        return noStore(reply).send({
          transactions: await store.listTransactions({
            month: q.month, categoryId: q.categoryId, account: q.account?.slice(0, 60),
            needsReview: q.needsReview === 'true', limit: Number.isFinite(limit) ? limit : undefined,
          }),
        });
      } catch (err) {
        return fail(reply, err);
      }
    },
  );

  const categoryIdOf = (body: Body | undefined): string | null | undefined =>
    body?.['categoryId'] === null ? null : typeof body?.['categoryId'] === 'string' && isUuid(body['categoryId']) ? body['categoryId'] : undefined;

  app.patch<{ Params: { id: string }; Body: Body }>('/api/budget/transactions/:id', RATE, async (request, reply) => {
    if (!owner(request, reply) || !goodId(reply, request.params.id)) return reply;
    const categoryId = categoryIdOf(request.body);
    if (categoryId === undefined) return reply.status(400).send({ error: 'categoryId must be a category id, or null to clear it' });
    try {
      if (categoryId !== null && request.body?.['remember'] === true) {
        return noStore(reply).send({ ok: true, ...(await store.approve([{ id: request.params.id, categoryId, remember: true }])) });
      }
      return noStore(reply).send({ ok: true, updated: await store.categorise([request.params.id], categoryId) });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.put<{ Params: { id: string }; Body: Body }>('/api/budget/transactions/:id/split', RATE, async (request, reply) => {
    if (!owner(request, reply) || !goodId(reply, request.params.id)) return reply;
    try {
      return noStore(reply).send({ ok: true, transaction: await store.split(request.params.id, request.body?.['parts']) });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.delete<{ Params: { id: string } }>('/api/budget/transactions/:id/split', RATE, async (request, reply) => {
    if (!owner(request, reply) || !goodId(reply, request.params.id)) return reply;
    try {
      return noStore(reply).send({ ok: true, transaction: await store.unsplit(request.params.id) });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<{ Body: Body }>('/api/budget/transactions/bulk-categorise', RATE, async (request, reply) => {
    if (!owner(request, reply)) return reply;
    const ids = request.body?.['ids'];
    const categoryId = categoryIdOf(request.body);
    if (!Array.isArray(ids) || !ids.every(i => typeof i === 'string' && isUuid(i))) return reply.status(400).send({ error: 'ids must be a list of transaction ids' });
    if (categoryId === undefined) return reply.status(400).send({ error: 'categoryId must be a category id, or null to clear it' });
    try {
      return noStore(reply).send({ ok: true, updated: await store.categorise(ids as string[], categoryId) });
    } catch (err) {
      return fail(reply, err);
    }
  });

  // Each call costs money, so it has a tighter limit than the rest.
  app.post('/api/budget/transactions/suggest', { config: { rateLimit: { max: 6, timeWindow: '1 minute' } } }, async (request, reply) => {
    if (!owner(request, reply)) return reply;
    if (!categoriser) return reply.status(503).send({ error: 'Suggestions are not available.' });
    try {
      return noStore(reply).send({ ok: true, ...(await categoriser.suggest()) });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<{ Body: Body }>('/api/budget/transactions/approve', RATE, async (request, reply) => {
    if (!owner(request, reply)) return reply;
    const items = request.body?.['items'];
    const good = (i: unknown): i is { id: string; categoryId: string; remember?: boolean } => {
      const item = i as { id?: unknown; categoryId?: unknown } | null;
      return typeof item?.id === 'string' && isUuid(item.id) && typeof item.categoryId === 'string' && isUuid(item.categoryId);
    };
    if (!Array.isArray(items) || !items.every(good)) return reply.status(400).send({ error: 'items must be a list of { id, categoryId, remember }' });
    try {
      return noStore(reply).send({ ok: true, ...(await store.approve(items.map(i => ({ id: i.id, categoryId: i.categoryId, remember: i.remember === true })))) });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.get('/api/budget/rules', RATE, async (request, reply) => {
    if (!owner(request, reply)) return reply;
    try {
      return noStore(reply).send(await store.getRules());
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.put<{ Body: Body }>('/api/budget/rules', RULES, async (request, reply) => {
    if (!owner(request, reply)) return reply;
    try {
      return noStore(reply).send({ ok: true, ...(await store.putRules(request.body?.['yaml'])) });
    } catch (err) {
      return fail(reply, err);
    }
  });

  // The file is sent as the raw request body, like the Books uploads. The parser is registered on this plugin only.
  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: MAX_UPLOAD_BYTES + 1024 },
    (_req, body, done) => done(null, body));

  app.post<{ Querystring: { name?: string; account?: string }; Body: Buffer }>(
    '/api/budget/imports',
    { bodyLimit: MAX_UPLOAD_BYTES + 1024, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (request, reply) => {
      if (!owner(request, reply)) return reply;
      const bytes = request.body;
      if (!Buffer.isBuffer(bytes)) return reply.status(400).send({ error: 'Send the file as the request body (application/octet-stream)' });
      try {
        const { name } = validateBankFile(request.query.name ?? '', bytes);
        const parsed = parseBankFile(name, bytes, request.query.account ?? '');
        const { added, duplicates } = await store.addTransactions(parsed.transactions);
        logger.info({ format: parsed.format, added, duplicates, skipped: parsed.skipped }, 'budget: bank file imported');
        if (added > 0) categoriser?.request();
        return noStore(reply).send({ ok: true, format: parsed.format, added, duplicates, skipped: parsed.skipped });
      } catch (err) {
        if (err instanceof BankFileError || err instanceof ImportError) return reply.status(400).send({ error: err.message });
        return fail(reply, err);
      }
    },
  );
}
