import { describe, it, expect, vi } from 'vitest';
import Fastify from 'fastify';
import { budgetTransferRoutes } from '../../../../src/channels/http/routes/budget-transfers.js';
import { BudgetError } from '../../../../src/budget/budget-store.js';
import type { Logger } from '../../../../src/logger.js';
import type { SessionStore } from '../../../../src/channels/http/session-auth.js';

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as unknown as Logger;
const SECRET = 'a-long-bootstrap-secret-for-tests-0123456789';
const auth = { 'x-web-bootstrap-secret': SECRET };
const ID = '11111111-1111-4111-8111-111111111111';

async function app(over: Record<string, unknown> = {}) {
  const transfers = {
    accounts: vi.fn(async () => ['A']), suggestions: vi.fn(async () => []), matches: vi.fn(async () => []), label: vi.fn(async () => undefined),
    remove: vi.fn(async () => undefined), confirm: vi.fn(async () => 2), progress: vi.fn(async () => ({ month: '2031-03', categories: [] })),
    savingsAccounts: vi.fn(async () => []), setSavingsAccount: vi.fn(async () => undefined), ...over,
  };
  const a = Fastify();
  await a.register(budgetTransferRoutes, { logger, transfers: transfers as never, webAppBootstrapSecret: SECRET, sessions: new Map() as SessionStore });
  return { a, transfers };
}

describe('budget transfer routes', () => {
  it('refuses every route without the owner session, before touching the store', async () => {
    const { a, transfers } = await app();
    for (const [method, url] of [
      ['GET', '/api/budget/transfers'], ['POST', '/api/budget/transfers'], ['GET', `/api/budget/transactions/${ID}/transfer-matches?account=A`],
      ['PUT', `/api/budget/transactions/${ID}/transfer`], ['DELETE', `/api/budget/transactions/${ID}/transfer`],
      ['GET', '/api/budget/savings?month=2031-03'], ['GET', '/api/budget/savings-accounts'], ['PUT', '/api/budget/savings-accounts'],
    ] as const) {
      expect((await a.inject({ method, url, payload: { account: 'A' } })).statusCode, url).toBe(401);
    }
    for (const fn of Object.values(transfers)) expect(fn).not.toHaveBeenCalled();
  });

  it('passes each call to the store', async () => {
    const { a, transfers } = await app();
    const get = async (url: string) => (await a.inject({ method: 'GET', url, headers: auth })).json();
    expect(await get('/api/budget/transfers?month=2031-03')).toEqual({ accounts: ['A'], suggestions: [] });
    expect(transfers.suggestions).toHaveBeenCalledWith('2031-03');
    expect(await get(`/api/budget/transactions/${ID}/transfer-matches?account=A`)).toEqual({ matches: [] });
    expect(transfers.matches).toHaveBeenCalledWith(ID, 'A');
    await a.inject({ method: 'PUT', url: `/api/budget/transactions/${ID}/transfer`, headers: auth, payload: { account: null } });
    expect(transfers.label).toHaveBeenCalledWith(ID, { account: null });
    await a.inject({ method: 'DELETE', url: `/api/budget/transactions/${ID}/transfer`, headers: auth });
    expect(transfers.remove).toHaveBeenCalledWith(ID);
    expect((await a.inject({ method: 'POST', url: '/api/budget/transfers', headers: auth, payload: { items: [] } })).json()).toEqual({ labelled: 2 });
    expect((await get('/api/budget/savings?month=2031-03')).month).toBe('2031-03');
    await a.inject({ method: 'PUT', url: '/api/budget/savings-accounts', headers: auth, payload: { account: 'A', categoryId: null } });
    expect(transfers.setSavingsAccount).toHaveBeenCalledWith({ account: 'A', categoryId: null });
  });

  it('answers 400 for a bad id, 409 with the reason for a refusal, and hides anything else', async () => {
    const { a, transfers } = await app({
      label: vi.fn(async () => { throw new BudgetError('on a submitted report', 'conflict'); }),
      accounts: vi.fn(async () => { throw new Error('connection string with a password'); }),
    });
    expect((await a.inject({ method: 'DELETE', url: '/api/budget/transactions/nope/transfer', headers: auth })).statusCode).toBe(400);
    expect(transfers.remove).not.toHaveBeenCalled();
    const refused = await a.inject({ method: 'PUT', url: `/api/budget/transactions/${ID}/transfer`, headers: auth, payload: {} });
    expect([refused.statusCode, refused.json()]).toEqual([409, { error: 'on a submitted report' }]);
    const broken = await a.inject({ method: 'GET', url: '/api/budget/transfers', headers: auth });
    expect([broken.statusCode, broken.json()]).toEqual([500, { error: 'Internal error' }]);
  });
});
