// The expense report routes: who may call them, what reaches the stores, and how a payment that needs checking answers.
import { describe, it, expect, vi } from 'vitest';
import Fastify from 'fastify';
import { expenseReportRoutes } from '../../../../../src/channels/http/routes/expense-reports.js';
import { ExpenseError } from '../../../../../src/expenses/common.js';
import type { Logger } from '../../../../../src/logger.js';
import type { SessionStore } from '../../../../../src/channels/http/session-auth.js';

const SECRET = 'a-long-bootstrap-secret-for-tests-0123456789';
const ID = '11111111-1111-4111-8111-111111111111';
const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as unknown as Logger;
const headers = { 'x-web-bootstrap-secret': SECRET };

async function build() {
  const expenses = {
    categories: vi.fn().mockResolvedValue([]), saveCategory: vi.fn(), report: vi.fn().mockResolvedValue({ id: ID }),
    updateLine: vi.fn(), setLabelVendor: vi.fn(),
  };
  const payments = { applyBankRow: vi.fn(), addManual: vi.fn(), bankRows: vi.fn().mockResolvedValue([]) };
  const sender = { sendBill: vi.fn(), previewBill: vi.fn().mockResolvedValue({ hash: 'h' }), previewPayment: vi.fn(), check: vi.fn() };
  const lists = {
    lists: vi.fn(),
    pick: vi.fn(async (_kind: string, id: unknown) => (id === undefined || id === null ? id : { id: String(id), name: `Name ${String(id)}` })),
  };
  const app = Fastify();
  await app.register(expenseReportRoutes, {
    logger, expenses: expenses as never, payments: payments as never, lists: lists as never, sender: sender as never,
    webAppBootstrapSecret: SECRET, sessions: new Map() as SessionStore,
  });
  return { app, expenses, payments, sender };
}

describe('expense report routes', () => {
  it('refuses a caller who is not signed in, and a malformed id', async () => {
    const { app, expenses } = await build();
    expect((await app.inject({ method: 'GET', url: '/api/budget/company-categories' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'GET', url: '/api/books/expense-reports/nope', headers })).statusCode).toBe(400);
    expect(expenses.report).not.toHaveBeenCalled();
  });

  it('stores QuickBooks choices by what the list says, never a name the caller sent', async () => {
    const { app, expenses } = await build();
    const res = await app.inject({ method: 'PUT', url: `/api/budget/company-categories/${ID}`, headers, payload: { locationId: '2', locationName: 'Forged', classId: null } });
    expect(res.statusCode).toBe(200);
    expect(expenses.saveCategory).toHaveBeenCalledWith(ID, { location: { id: '2', name: 'Name 2' }, qboClass: null, expenseAccount: undefined, taxCode: undefined });
  });

  it('answers 409 with what to confirm, and sends a bank row and a hand entry to their own calls', async () => {
    const { app, payments } = await build();
    payments.applyBankRow.mockRejectedValueOnce(new ExpenseError('check it', 'conflict', [{ kind: 'duplicate', message: 'check it' }]));
    const url = `/api/books/expense-reports/${ID}/payments`;
    const first = await app.inject({ method: 'POST', url, headers, payload: { batchId: 'ab', rowId: 'r1', amountCents: 5 } });
    expect(first.statusCode).toBe(409);
    expect(first.json()).toEqual({ error: 'check it', warnings: [{ kind: 'duplicate', message: 'check it' }] });
    await app.inject({ method: 'POST', url, headers, payload: { amountCents: 5, paidOn: '2031-01-02' } });
    expect(payments.addManual).toHaveBeenCalledWith(ID, { amountCents: 5, paidOn: '2031-01-02' });
    expect(payments.applyBankRow).toHaveBeenCalledTimes(1);
  });

  it('sends nothing for a caller who is not signed in, and passes the previewed fingerprint on', async () => {
    const { app, sender } = await build();
    const url = `/api/books/expense-reports/${ID}/bill/send`;
    expect((await app.inject({ method: 'POST', url, payload: { hash: 'h' } })).statusCode).toBe(401);
    expect(sender.sendBill).not.toHaveBeenCalled();
    expect((await app.inject({ method: 'POST', url: `/api/books/expense-reports/${ID}/bill/preview`, headers })).json()).toEqual({ preview: { hash: 'h' } });
    expect(sender.sendBill).not.toHaveBeenCalled();
    await app.inject({ method: 'POST', url, headers, payload: { hash: 'h', confirm: ['similar_bill'] } });
    expect(sender.sendBill).toHaveBeenCalledWith(ID, { hash: 'h', confirm: ['similar_bill'] });
  });

  it('needs a vendor id to set a payee, and hides an unexpected failure', async () => {
    const { app, expenses } = await build();
    expect((await app.inject({ method: 'PUT', url: `/api/books/expense-vendors/${ID}`, headers, payload: {} })).statusCode).toBe(400);
    expect(expenses.setLabelVendor).not.toHaveBeenCalled();
    expenses.categories.mockRejectedValueOnce(new Error('database password in here'));
    const res = await app.inject({ method: 'GET', url: '/api/budget/company-categories', headers });
    expect(res.statusCode).toBe(500);
    expect(res.body).not.toContain('password');
  });
});
