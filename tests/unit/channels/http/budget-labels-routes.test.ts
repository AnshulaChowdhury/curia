import { describe, it, expect, vi } from 'vitest';
import Fastify from 'fastify';
import { budgetLabelsRoutes } from '../../../../src/channels/http/routes/budget-labels.js';
import { BudgetError } from '../../../../src/budget/budget-store.js';
import type { Logger } from '../../../../src/logger.js';
import type { SessionStore } from '../../../../src/channels/http/session-auth.js';

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as unknown as Logger;
const SECRET = 'a-long-bootstrap-secret-for-tests-0123456789';
const auth = { 'x-web-bootstrap-secret': SECRET };
const ID = '11111111-1111-4111-8111-111111111111';
const ROUTES = [
  ['GET', '/api/budget/labels'], ['POST', '/api/budget/labels'], ['PATCH', `/api/budget/labels/${ID}`], ['DELETE', `/api/budget/labels/${ID}`],
  ['GET', '/api/budget/account-labels'], ['PUT', '/api/budget/account-labels'], ['PUT', `/api/budget/accounts/${ID}/label`], ['PUT', `/api/budget/categories/${ID}/label`],
] as const;

async function app(over: Record<string, unknown> = {}) {
  const labels = {
    list: vi.fn(async () => []), create: vi.fn(async () => ({ id: ID })), rename: vi.fn(async () => ({ id: ID })), delete: vi.fn(async () => undefined),
    accounts: vi.fn(async () => []), setAccountLabel: vi.fn(async () => undefined), setEntryLabel: vi.fn(async () => undefined), setCategoryLabel: vi.fn(async () => undefined), ...over,
  };
  const a = Fastify();
  await a.register(budgetLabelsRoutes, { logger, labels: labels as never, webAppBootstrapSecret: SECRET, sessions: new Map() as SessionStore });
  return { a, labels };
}

describe('/api/budget labels', () => {
  it('refuses every route without the owner session, before touching the store', async () => {
    const { a, labels } = await app();
    for (const [method, url] of ROUTES) expect((await a.inject({ method, url, payload: {} })).statusCode, `${method} ${url}`).toBe(401);
    for (const fn of Object.values(labels)) expect(fn).not.toHaveBeenCalled();
  });

  it('passes each change to the store, uncached', async () => {
    const { a, labels } = await app();
    const made = await a.inject({ method: 'POST', url: '/api/budget/labels', headers: auth, payload: { name: 'Joint' } });
    expect([made.statusCode, made.headers['cache-control']]).toEqual([201, 'no-store']);
    await a.inject({ method: 'PATCH', url: `/api/budget/labels/${ID}`, headers: auth, payload: { name: 'Shared' } });
    await a.inject({ method: 'PUT', url: '/api/budget/account-labels', headers: auth, payload: { account: 'Chequing', labelId: ID } });
    await a.inject({ method: 'PUT', url: `/api/budget/accounts/${ID}/label`, headers: auth, payload: { labelId: null } });
    await a.inject({ method: 'PUT', url: `/api/budget/categories/${ID}/label`, headers: auth, payload: { labelId: ID } });
    await a.inject({ method: 'DELETE', url: `/api/budget/labels/${ID}`, headers: auth });
    expect(labels.create).toHaveBeenCalledWith('Joint');
    expect(labels.rename).toHaveBeenCalledWith(ID, 'Shared');
    expect(labels.setAccountLabel).toHaveBeenCalledWith('Chequing', ID);
    expect(labels.setEntryLabel).toHaveBeenCalledWith(ID, null);
    expect(labels.setCategoryLabel).toHaveBeenCalledWith(ID, ID);
    expect(labels.delete).toHaveBeenCalledWith(ID);
  });

  it('answers 400 for a bad id, 404 and 409 for the store\'s refusals, and hides anything else', async () => {
    const { a, labels } = await app({
      create: vi.fn(async () => { throw new BudgetError('A label with that name already exists', 'conflict'); }),
      delete: vi.fn(async () => { throw new BudgetError('No such label', 'not_found'); }),
      list: vi.fn(async () => { throw new Error('connection string with a password'); }),
    });
    expect((await a.inject({ method: 'DELETE', url: '/api/budget/labels/nope', headers: auth })).statusCode).toBe(400);
    expect(labels.delete).not.toHaveBeenCalled();
    expect((await a.inject({ method: 'DELETE', url: `/api/budget/labels/${ID}`, headers: auth })).statusCode).toBe(404);
    expect((await a.inject({ method: 'POST', url: '/api/budget/labels', headers: auth, payload: { name: 'x' } })).statusCode).toBe(409);
    const broken = await a.inject({ method: 'GET', url: '/api/budget/labels', headers: auth });
    expect([broken.statusCode, broken.json()]).toEqual([500, { error: 'Internal error' }]);
  });
});
