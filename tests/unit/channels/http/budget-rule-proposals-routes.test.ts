import { describe, it, expect, vi } from 'vitest';
import Fastify from 'fastify';
import { budgetRuleProposalRoutes } from '../../../../src/channels/http/routes/budget-rule-proposals.js';
import { BudgetError } from '../../../../src/budget/budget-store.js';
import type { Logger } from '../../../../src/logger.js';
import type { SessionStore } from '../../../../src/channels/http/session-auth.js';

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as unknown as Logger;
const SECRET = 'a-long-bootstrap-secret-for-tests-0123456789';
const auth = { 'x-web-bootstrap-secret': SECRET };
const ID = '11111111-1111-4111-8111-111111111111';

async function app(over: Record<string, unknown> = {}) {
  const proposals = { pending: vi.fn(async () => null), apply: vi.fn(async () => ({ rules: 1, changed: 4 })), discard: vi.fn(async () => undefined), ...over };
  const a = Fastify();
  await a.register(budgetRuleProposalRoutes, { logger, proposals: proposals as never, webAppBootstrapSecret: SECRET, sessions: new Map() as SessionStore });
  return { a, proposals };
}

describe('/api/budget/rule-proposals', () => {
  it('refuses every route without the owner session, before touching the store', async () => {
    const { a, proposals } = await app();
    for (const [method, url] of [['GET', '/api/budget/rule-proposals?conversationId=c'], ['POST', `/api/budget/rule-proposals/${ID}/apply`], ['POST', `/api/budget/rule-proposals/${ID}/discard`]] as const) {
      expect((await a.inject({ method, url, payload: { conversationId: 'c' } })).statusCode, url).toBe(401);
    }
    for (const fn of Object.values(proposals)) expect(fn).not.toHaveBeenCalled();
  });

  it('shows, applies and discards the proposal of the chat named', async () => {
    const { a, proposals } = await app();
    const got = await a.inject({ method: 'GET', url: '/api/budget/rule-proposals?conversationId=chat-1', headers: auth });
    expect([got.json(), got.headers['cache-control']]).toEqual([{ proposal: null }, 'no-store']);
    expect((await a.inject({ method: 'POST', url: `/api/budget/rule-proposals/${ID}/apply`, headers: auth, payload: { conversationId: 'chat-1' } })).json()).toEqual({ ok: true, rules: 1, changed: 4 });
    await a.inject({ method: 'POST', url: `/api/budget/rule-proposals/${ID}/discard`, headers: auth, payload: { conversationId: 'chat-1' } });
    expect(proposals.pending).toHaveBeenCalledWith('chat-1');
    expect(proposals.apply).toHaveBeenCalledWith(ID, 'chat-1');
    expect(proposals.discard).toHaveBeenCalledWith(ID, 'chat-1');
  });

  it('answers 400 for a bad id or chat, 409 for a stale proposal, and hides anything else', async () => {
    const { a, proposals } = await app({
      apply: vi.fn(async () => { throw new BudgetError('changed since', 'conflict'); }),
      pending: vi.fn(async () => { throw new Error('connection string with a password'); }),
    });
    expect((await a.inject({ method: 'GET', url: '/api/budget/rule-proposals', headers: auth })).statusCode).toBe(400);
    expect((await a.inject({ method: 'POST', url: '/api/budget/rule-proposals/nope/apply', headers: auth, payload: { conversationId: 'c' } })).statusCode).toBe(400);
    expect((await a.inject({ method: 'POST', url: `/api/budget/rule-proposals/${ID}/apply`, headers: auth, payload: {} })).statusCode).toBe(400);
    expect(proposals.apply).not.toHaveBeenCalled();
    expect((await a.inject({ method: 'POST', url: `/api/budget/rule-proposals/${ID}/apply`, headers: auth, payload: { conversationId: 'c' } })).statusCode).toBe(409);
    const broken = await a.inject({ method: 'GET', url: '/api/budget/rule-proposals?conversationId=c', headers: auth });
    expect([broken.statusCode, broken.json()]).toEqual([500, { error: 'Internal error' }]);
  });
});
