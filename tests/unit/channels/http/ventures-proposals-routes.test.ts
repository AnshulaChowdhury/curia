// /api/ventures/proposals: the owner's answer to what the Project Manager proposed. Owner only; revising and keeping
// the files go straight to the store, and a proposal no longer waiting is a 409.
import { describe, it, expect, vi } from 'vitest';
import Fastify from 'fastify';
import { ventureProposalRoutes } from '../../../../src/channels/http/routes/ventures-proposals.js';
import { VentureError } from '../../../../src/ventures/venture-error.js';
import type { Logger } from '../../../../src/logger.js';
import type { SessionStore } from '../../../../src/channels/http/session-auth.js';

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as unknown as Logger;
const SECRET = 'a-long-bootstrap-secret-for-tests-0123456789';
const auth = { 'x-web-bootstrap-secret': SECRET };
const ID = '11111111-1111-4111-8111-111111111111';

async function app(over: Record<string, unknown> = {}) {
  const proposals = {
    pending: vi.fn(async () => null), apply: vi.fn(async () => ({ applied: 1, business: 'Acme', filed: 0 })), discard: vi.fn(async () => undefined),
    revise: vi.fn(async () => ({ proposal: { id: ID }, alsoUnticked: [] })), saveFiles: vi.fn(async () => ({ filed: 1, alreadyThere: 0, business: 'Acme' })), ...over,
  };
  const a = Fastify();
  await a.register(ventureProposalRoutes, { logger, proposals: proposals as never, webAppBootstrapSecret: SECRET, sessions: new Map() as SessionStore });
  return { a, proposals };
}

describe('/api/ventures/proposals', () => {
  it('refuses revising and keeping files without the owner', async () => {
    const { a, proposals } = await app();
    expect((await a.inject({ method: 'PATCH', url: `/api/ventures/proposals/${ID}`, payload: { conversationId: 'c1' } })).statusCode).toBe(401);
    expect((await a.inject({ method: 'POST', url: `/api/ventures/proposals/${ID}/save-files`, payload: { conversationId: 'c1' } })).statusCode).toBe(401);
    expect(proposals.revise).not.toHaveBeenCalled();
    expect(proposals.saveFiles).not.toHaveBeenCalled();
  });

  it('passes the owner\'s revision to the store and returns the revised card', async () => {
    const { a, proposals } = await app();
    const body = { conversationId: 'c1', exclude: ['2'], settle: { 1: { target: { option: 0 } } } };
    const res = await a.inject({ method: 'PATCH', url: `/api/ventures/proposals/${ID}`, headers: auth, payload: body });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ proposal: { id: ID }, alsoUnticked: [] });
    expect(proposals.revise).toHaveBeenCalledWith(ID, 'c1', body);
  });

  it('keeps the files with the business', async () => {
    const { a, proposals } = await app();
    const res = await a.inject({ method: 'POST', url: `/api/ventures/proposals/${ID}/save-files`, headers: auth, payload: { conversationId: 'c1' } });
    expect(res.json()).toEqual({ ok: true, filed: 1, alreadyThere: 0, business: 'Acme' });
    expect(proposals.saveFiles).toHaveBeenCalledWith(ID, 'c1');
  });

  it('needs a proposal id and a chat, and answers a refusal with its words', async () => {
    const { a } = await app();
    expect((await a.inject({ method: 'PATCH', url: '/api/ventures/proposals/nope', headers: auth, payload: { conversationId: 'c1' } })).statusCode).toBe(400);
    expect((await a.inject({ method: 'PATCH', url: `/api/ventures/proposals/${ID}`, headers: auth, payload: {} })).statusCode).toBe(400);
    const gone = await app({ revise: vi.fn(async () => { throw new VentureError('That proposal is no longer waiting', 'conflict'); }) });
    const res = await gone.a.inject({ method: 'PATCH', url: `/api/ventures/proposals/${ID}`, headers: auth, payload: { conversationId: 'c1' } });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: 'That proposal is no longer waiting' });
    const bad = await app({ revise: vi.fn(async () => { throw new VentureError('Tick its goal first'); }) });
    expect((await bad.a.inject({ method: 'PATCH', url: `/api/ventures/proposals/${ID}`, headers: auth, payload: { conversationId: 'c1' } })).statusCode).toBe(400);
  });
});
