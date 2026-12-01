import { describe, it, expect, vi } from 'vitest';
import Fastify from 'fastify';
import { budgetCommentRoutes } from '../../../../src/channels/http/routes/budget-comments.js';
import { BudgetError } from '../../../../src/budget/budget-store.js';
import type { Logger } from '../../../../src/logger.js';
import type { SessionStore } from '../../../../src/channels/http/session-auth.js';

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as unknown as Logger;
const SECRET = 'a-long-bootstrap-secret-for-tests-0123456789';
const auth = { 'x-web-bootstrap-secret': SECRET };
const ID = '11111111-1111-4111-8111-111111111111';

async function app(over: Record<string, unknown> = {}) {
  const comments = {
    list: vi.fn(async () => []), add: vi.fn(async () => ({ id: ID })), remove: vi.fn(async () => undefined),
    pending: vi.fn(async () => null), apply: vi.fn(async () => ({ added: 2 })), discard: vi.fn(async () => undefined),
    setCategory: vi.fn(async () => ({ id: ID })), categoryChoices: vi.fn(async () => [{ id: ID, name: 'Food' }]), ...over,
  };
  const a = Fastify();
  await a.register(budgetCommentRoutes, { logger, comments: comments as never, webAppBootstrapSecret: SECRET, sessions: new Map() as SessionStore });
  return { a, comments };
}

describe('/api/budget/comments', () => {
  it('refuses every route without the owner session, before touching the store', async () => {
    const { a, comments } = await app();
    for (const [method, url] of [
      ['GET', '/api/budget/comments'], ['POST', '/api/budget/comments'], ['DELETE', `/api/budget/comments/${ID}`],
      ['GET', '/api/budget/comment-proposals?conversationId=c'], ['PATCH', `/api/budget/comment-proposals/${ID}`], ['POST', `/api/budget/comment-proposals/${ID}/apply`], ['POST', `/api/budget/comment-proposals/${ID}/discard`],
    ] as const) {
      expect((await a.inject({ method, url, payload: { conversationId: 'c', month: '2031-03', text: 'x' } })).statusCode, url).toBe(401);
    }
    for (const fn of Object.values(comments)) expect(fn).not.toHaveBeenCalled();
  });

  it('lists, adds and deletes, passing on only the fields of a comment', async () => {
    const { a, comments } = await app();
    const got = await a.inject({ method: 'GET', url: '/api/budget/comments', headers: auth });
    expect([got.json(), got.headers['cache-control']]).toEqual([{ comments: [] }, 'no-store']);
    const made = await a.inject({ method: 'POST', url: '/api/budget/comments', headers: auth, payload: { month: '2031-03', text: 'hi', author: 'assistant' } });
    expect(made.statusCode).toBe(201);
    expect(comments.add).toHaveBeenCalledWith({ categoryId: undefined, month: '2031-03', text: 'hi' });
    expect((await a.inject({ method: 'DELETE', url: `/api/budget/comments/${ID}`, headers: auth })).json()).toEqual({ ok: true });
    expect(comments.remove).toHaveBeenCalledWith(ID);
    expect((await a.inject({ method: 'DELETE', url: '/api/budget/comments/nope', headers: auth })).statusCode).toBe(400);
  });

  it('shows, applies and discards the proposal of the chat named', async () => {
    const { a, comments } = await app();
    expect((await a.inject({ method: 'GET', url: '/api/budget/comment-proposals?conversationId=chat-1', headers: auth })).json()).toEqual({ proposal: null, categories: [] });
    expect((await a.inject({ method: 'POST', url: `/api/budget/comment-proposals/${ID}/apply`, headers: auth, payload: { conversationId: 'chat-1' } })).json()).toEqual({ ok: true, added: 2 });
    await a.inject({ method: 'POST', url: `/api/budget/comment-proposals/${ID}/discard`, headers: auth, payload: { conversationId: 'chat-1' } });
    expect(comments.pending).toHaveBeenCalledWith('chat-1');
    expect(comments.apply).toHaveBeenCalledWith(ID, 'chat-1');
    expect(comments.discard).toHaveBeenCalledWith(ID, 'chat-1');
  });

  it('saves the category chosen for one comment, and shows the choices with the proposal', async () => {
    const { a, comments } = await app({ pending: vi.fn(async () => ({ id: ID })) });
    const choices = [{ id: ID, name: 'Food' }];
    expect((await a.inject({ method: 'GET', url: '/api/budget/comment-proposals?conversationId=c', headers: auth })).json()).toEqual({ proposal: { id: ID }, categories: choices });
    const picked = await a.inject({ method: 'PATCH', url: `/api/budget/comment-proposals/${ID}`, headers: auth, payload: { conversationId: 'c', index: 1, categoryId: ID } });
    expect([picked.json(), picked.headers['cache-control']]).toEqual([{ proposal: { id: ID }, categories: choices }, 'no-store']);
    expect(comments.setCategory).toHaveBeenCalledWith(ID, 'c', 1, ID);
    expect((await a.inject({ method: 'PATCH', url: '/api/budget/comment-proposals/nope', headers: auth, payload: { conversationId: 'c' } })).statusCode).toBe(400);
    expect(comments.setCategory).toHaveBeenCalledTimes(1);
  });

  it('still shows the proposal when the categories cannot be read', async () => {
    const { a } = await app({ pending: vi.fn(async () => ({ id: ID })), categoryChoices: vi.fn(async () => { throw new Error('down'); }) });
    expect((await a.inject({ method: 'GET', url: '/api/budget/comment-proposals?conversationId=c', headers: auth })).json()).toEqual({ proposal: { id: ID }, categories: [] });
  });

  it('answers 400 for a bad id or chat, 409 for a stale proposal, and hides anything else', async () => {
    const { a, comments } = await app({
      apply: vi.fn(async () => { throw new BudgetError('changed since', 'conflict'); }),
      list: vi.fn(async () => { throw new Error('connection string with a password'); }),
    });
    expect((await a.inject({ method: 'GET', url: '/api/budget/comment-proposals', headers: auth })).statusCode).toBe(400);
    expect((await a.inject({ method: 'POST', url: `/api/budget/comment-proposals/${ID}/apply`, headers: auth, payload: {} })).statusCode).toBe(400);
    expect(comments.apply).not.toHaveBeenCalled();
    expect((await a.inject({ method: 'POST', url: `/api/budget/comment-proposals/${ID}/apply`, headers: auth, payload: { conversationId: 'c' } })).statusCode).toBe(409);
    const broken = await a.inject({ method: 'GET', url: '/api/budget/comments', headers: auth });
    expect([broken.statusCode, broken.json()]).toEqual([500, { error: 'Internal error' }]);
  });
});
