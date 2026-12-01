// expense-reports.ts — company expenses and their reports (ADR-076, ADR-077), owner only. Only the send
// calls write to QuickBooks, one entry each, and nothing is reachable by an agent.
//
//   GET    /api/budget/company-categories              — { categories[] }: the company-expense categories
//   PUT    /api/budget/company-categories/:id          — { locationId?, classId?, accountId?, taxCodeId? }: mark it, set choices
//   DELETE /api/budget/company-categories/:id          — it is no longer a company expense
//   GET    /api/books/quickbooks-lists                 — locations, classes, expense accounts, tax codes, vendors
//   POST   /api/books/expense-reports/refresh          — bring drafts up to date; returns the whole page
//   PUT    /api/books/expense-settings                 — { frequency, startDate }
//   PUT    /api/books/expense-vendors/:id              — { vendorId }: who is repaid for an account label
//   GET    /api/books/expense-reports/:id              — { report }
//   PATCH  /api/books/expense-reports/:id              — { vendorId?, billDate? }: a draft's own payee and date
//   POST   /api/books/expense-reports/:id/submit       — { lineIds[] }
//   POST   /api/books/expense-reports/:id/reopen
//   PATCH  /api/books/expense-reports/:id/lines/:lineId       — { accountId?, taxCodeId?, classId?, memo?, receiptKept? }
//   POST   /api/books/expense-reports/:id/lines/:lineId/move  — { to: 'next' | 'back' }
//   POST   /api/books/expense-reports/:id/lines/:lineId/leave-off
//   DELETE /api/books/expense-exclusions/:id           — restore a transaction that was left off
//   GET    /api/books/expense-bank-rows                — { rows[] }: bank payments with money left to apply
//   POST   /api/books/expense-reports/:id/payments     — { batchId, rowId, amountCents } or { amountCents, paidOn, note }
//   DELETE /api/books/expense-reports/:id/payments/:paymentId
//
//   POST   /api/books/expense-reports/:id/bill/preview        — { preview }: exactly what would be sent
//   POST   /api/books/expense-reports/:id/bill/send           — { hash, confirm? }: send the previewed bill
//   POST   /api/books/expense-reports/:id/payments/:paymentId/preview — { accountId? }
//   POST   /api/books/expense-reports/:id/payments/:paymentId/send    — { accountId, hash, confirm? }
//   POST   /api/books/expense-reports/:id/payments/:paymentId/link    — { qboId, accountId?, confirm? }: record one already in QuickBooks
//   POST   /api/books/expense-sends/:id/check | /discard      — an attempt without a clear answer, or one removed there
//   POST   /api/books/expense-reports/:id/quickbooks-refresh  — read its entries back and note what differs
//
// A payment or a send that needs checking first answers 409 with { warnings[] }; calling again with { confirm: [kinds] }
// goes ahead.

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Logger } from '../../../logger.js';
import { ExpenseError } from '../../../expenses/common.js';
import type { ExpenseStore } from '../../../expenses/expense-store.js';
import type { PaymentStore } from '../../../expenses/payment-store.js';
import type { ExpenseQboLists } from '../../../expenses/qbo-lists.js';
import type { ExpenseSender } from '../../../expenses/qbo-send.js';
import { assertSecret, type SessionStore } from '../session-auth.js';
import { isUuid } from '../../../util/uuid.js';

export interface ExpenseReportRouteOptions {
  logger: Logger;
  expenses: Pick<ExpenseStore, 'categories' | 'saveCategory' | 'removeCategory' | 'saveSettings' | 'setLabelVendor' | 'refresh' | 'report'
    | 'updateReport' | 'updateLine' | 'leaveOff' | 'restore' | 'moveLine' | 'submit' | 'reopen'>;
  payments: Pick<PaymentStore, 'applyBankRow' | 'addManual' | 'remove' | 'bankRows'>;
  lists: Pick<ExpenseQboLists, 'lists' | 'pick'>;
  sender: Pick<ExpenseSender, 'previewBill' | 'sendBill' | 'previewPayment' | 'sendPayment' | 'link' | 'check' | 'discard' | 'refresh'>;
  webAppBootstrapSecret: string | undefined;
  sessions: SessionStore;
}

type Body = Record<string, unknown>;
type Params = { id: string; lineId: string; paymentId: string };

export async function expenseReportRoutes(app: FastifyInstance, options: ExpenseReportRouteOptions): Promise<void> {
  const { logger, expenses, payments, lists, sender, webAppBootstrapSecret, sessions } = options;
  const RATE = { bodyLimit: 64 * 1024, config: { rateLimit: { max: 120, timeWindow: '1 minute' } } };
  /** Calls that read or write QuickBooks. */
  const SLOW = { bodyLimit: 16 * 1024, config: { rateLimit: { max: 30, timeWindow: '1 minute' } } };

  /** Runs one owner-only call: the session check, and the ids in the path, come first. */
  const handle = (act: (params: Params, body: Body) => Promise<object>) =>
    async (request: FastifyRequest, reply: FastifyReply) => {
      if (!assertSecret(request, reply, webAppBootstrapSecret, sessions)) return reply;
      const params = request.params as Params;
      if (Object.values(params).some(v => !isUuid(v))) return reply.status(400).send({ error: 'Bad id' });
      const body = request.body && typeof request.body === 'object' && !Array.isArray(request.body) ? request.body as Body : {};
      try {
        return reply.header('Cache-Control', 'no-store').send(await act(params, body));
      } catch (err) {
        if (err instanceof ExpenseError) {
          return reply.status(err.kind === 'not_found' ? 404 : err.kind === 'conflict' ? 409 : 400)
            .send({ error: err.message, ...(err.warnings ? { warnings: err.warnings } : {}) });
        }
        logger.error({ err }, 'expenses: call failed');
        return reply.status(500).send({ error: 'Internal error' });
      }
    };
  const ok = { ok: true };
  /** The report as it now stands, after a change to it. */
  const after = async (id: string, change: Promise<void>): Promise<object> => {
    await change;
    return { report: await expenses.report(id) };
  };

  app.get('/api/budget/company-categories', RATE, handle(async () => ({ categories: await expenses.categories() })));
  app.put('/api/budget/company-categories/:id', RATE, handle(async ({ id }, body) => {
    await expenses.saveCategory(id, {
      location: await lists.pick('locations', body['locationId']),
      qboClass: await lists.pick('classes', body['classId']),
      expenseAccount: await lists.pick('expenseAccounts', body['accountId']),
      taxCode: await lists.pick('taxCodes', body['taxCodeId']),
    });
    return ok;
  }));
  app.delete('/api/budget/company-categories/:id', RATE, handle(async ({ id }) => { await expenses.removeCategory(id); return ok; }));

  app.get('/api/books/quickbooks-lists', RATE, handle(async () => lists.lists()));
  app.post('/api/books/expense-reports/refresh', RATE, handle(async () => expenses.refresh()));
  app.put('/api/books/expense-settings', RATE, handle(async (_params, body) => {
    await expenses.saveSettings({ frequency: body['frequency'], startDate: body['startDate'] });
    return ok;
  }));
  app.put('/api/books/expense-vendors/:id', RATE, handle(async ({ id }, body) => {
    const vendor = await lists.pick('vendors', body['vendorId']);
    if (vendor === undefined) throw new ExpenseError('vendorId is required: a vendor id, or null');
    await expenses.setLabelVendor(id, vendor);
    return ok;
  }));

  app.get('/api/books/expense-reports/:id', RATE, handle(async ({ id }) => ({ report: await expenses.report(id) })));
  app.patch('/api/books/expense-reports/:id', RATE, handle(async ({ id }, body) =>
    after(id, expenses.updateReport(id, { vendor: await lists.pick('vendors', body['vendorId']), billDate: body['billDate'] }))));
  app.post('/api/books/expense-reports/:id/submit', RATE, handle(async ({ id }, body) => after(id, expenses.submit(id, body['lineIds']))));
  app.post('/api/books/expense-reports/:id/reopen', RATE, handle(async ({ id }) => { await expenses.reopen(id); return ok; }));

  app.patch('/api/books/expense-reports/:id/lines/:lineId', RATE, handle(async ({ id, lineId }, body) =>
    after(id, expenses.updateLine(id, lineId, {
      expenseAccount: await lists.pick('expenseAccounts', body['accountId']),
      taxCode: await lists.pick('taxCodes', body['taxCodeId']),
      qboClass: await lists.pick('classes', body['classId']),
      memo: body['memo'],
      receiptKept: body['receiptKept'],
    }))));
  // Both can leave the report empty, and so gone: the page reads the list again.
  app.post('/api/books/expense-reports/:id/lines/:lineId/move', RATE, handle(async ({ id, lineId }, body) => {
    await expenses.moveLine(id, lineId, body['to']);
    return ok;
  }));
  app.post('/api/books/expense-reports/:id/lines/:lineId/leave-off', RATE, handle(async ({ id, lineId }) => {
    await expenses.leaveOff(id, lineId);
    return ok;
  }));
  app.delete('/api/books/expense-exclusions/:id', RATE, handle(async ({ id }) => { await expenses.restore(id); return ok; }));

  app.get('/api/books/expense-bank-rows', RATE, handle(async () => ({ rows: await payments.bankRows() })));
  app.post('/api/books/expense-reports/:id/payments', RATE, handle(async ({ id }, body) =>
    after(id, body['batchId'] !== undefined ? payments.applyBankRow(id, body) : payments.addManual(id, body))));
  app.delete('/api/books/expense-reports/:id/payments/:paymentId', RATE, handle(async ({ id, paymentId }) =>
    after(id, payments.remove(id, paymentId))));

  const PAYMENT = '/api/books/expense-reports/:id/payments/:paymentId';
  app.post('/api/books/expense-reports/:id/bill/preview', SLOW, handle(async ({ id }) => ({ preview: await sender.previewBill(id) })));
  app.post('/api/books/expense-reports/:id/bill/send', SLOW, handle(async ({ id }, body) => after(id, sender.sendBill(id, body))));
  app.post(`${PAYMENT}/preview`, SLOW, handle(async ({ id, paymentId }, body) => ({ preview: await sender.previewPayment(id, paymentId, body) })));
  app.post(`${PAYMENT}/send`, SLOW, handle(async ({ id, paymentId }, body) => after(id, sender.sendPayment(id, paymentId, body))));
  app.post(`${PAYMENT}/link`, SLOW, handle(async ({ id, paymentId }, body) => after(id, sender.link(id, paymentId, body))));
  app.post('/api/books/expense-sends/:id/check', SLOW, handle(async ({ id }) => { await sender.check(id); return ok; }));
  app.post('/api/books/expense-sends/:id/discard', SLOW, handle(async ({ id }) => { await sender.discard(id); return ok; }));
  app.post('/api/books/expense-reports/:id/quickbooks-refresh', SLOW, handle(async ({ id }) => after(id, sender.refresh(id))));
}
