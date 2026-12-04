import { describe, it, expect, vi } from 'vitest';
import Fastify from 'fastify';
import { budgetSplitProposalRoutes } from '../../../../src/channels/http/routes/budget-split-proposals.js';
import { BudgetError } from '../../../../src/budget/budget-store.js';
import type { Logger } from '../../../../src/logger.js';
import type { SessionStore } from '../../../../src/channels/http/session-auth.js';

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as unknown as Logger;
const SECRET = 'a-long-bootstrap-secret-for-tests-0123456789';
const auth = { 'x-web-bootstrap-secret': SECRET };
const ID = '11111111-1111-4111-8111-111111111111';

async function app(over: Record<string, unknown> = {}) {
  const splits = { pending: vi.fn(async () => null), apply: vi.fn(async () => ({ split: 2 })), discard: vi.fn(async () => undefined), ...over };
  const a = Fastify();
  await a.register(budgetSplitProposalRoutes, { logger, splits: splits as never, webAppBootstrapSecret: SECRET, sessions: new Map() as SessionStore });
  return { a, splits };
}

describe('/api/budget/split-proposals', () => {
  it('refuses every route without the owner session, before touching the store', async () => {
    const { a, splits } = await app();
    for (const [method, url] of [
      ['GET', '/api/budget/split-proposals?conversationId=c'], ['POST', `/api/budget/split-proposals/${ID}/apply`], ['POST', `/api/budget/split-proposals/${ID}/discard`],
    ] as const) {
      expect((await a.inject({ method, url, payload: { conversationId: 'c' } })).statusCode, url).toBe(401);
    }
    for (const fn of Object.values(splits)) expect(fn).not.toHaveBeenCalled();
  });

  it('reads the waiting proposal for one chat, and needs the chat', async () => {
    const { a, splits } = await app();
    expect((await a.inject({ method: 'GET', url: '/api/budget/split-proposals', headers: auth })).statusCode).toBe(400);
    const got = await a.inject({ method: 'GET', url: '/api/budget/split-proposals?conversationId=chat-1', headers: auth });
    expect([got.json(), got.headers['cache-control']]).toEqual([{ proposal: null }, 'no-store']);
    expect(splits.pending).toHaveBeenCalledWith('chat-1');
  });

  it('applies or discards for the chat named, and answers a stale proposal with 409', async () => {
    const { a, splits } = await app({ discard: vi.fn(async () => { throw new BudgetError('That proposal is no longer waiting', 'conflict'); }) });
    expect((await a.inject({ method: 'POST', url: '/api/budget/split-proposals/x/apply', headers: auth, payload: { conversationId: 'chat-1' } })).statusCode).toBe(400);
    expect((await a.inject({ method: 'POST', url: `/api/budget/split-proposals/${ID}/apply`, headers: auth, payload: {} })).statusCode).toBe(400);
    const done = await a.inject({ method: 'POST', url: `/api/budget/split-proposals/${ID}/apply`, headers: auth, payload: { conversationId: 'chat-1' } });
    expect(done.json()).toEqual({ ok: true, split: 2 });
    expect(splits.apply).toHaveBeenCalledWith(ID, 'chat-1');
    const stale = await a.inject({ method: 'POST', url: `/api/budget/split-proposals/${ID}/discard`, headers: auth, payload: { conversationId: 'chat-1' } });
    expect([stale.statusCode, stale.json()]).toEqual([409, { error: 'That proposal is no longer waiting' }]);
  });

  it('hides an unexpected failure', async () => {
    const { a } = await app({ pending: vi.fn(async () => { throw new Error('password=hunter2'); }) });
    const res = await a.inject({ method: 'GET', url: '/api/budget/split-proposals?conversationId=chat-1', headers: auth });
    expect([res.statusCode, res.body.includes('hunter2')]).toEqual([500, false]);
  });
});
