import { describe, it, expect, vi } from 'vitest';
import Fastify from 'fastify';
import { ventureMeetingRoutes } from '../../../../src/channels/http/routes/ventures-meetings.js';
import { VentureError } from '../../../../src/ventures/venture-error.js';
import type { Logger } from '../../../../src/logger.js';
import type { SessionStore } from '../../../../src/channels/http/session-auth.js';

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as unknown as Logger;
const SECRET = 'a-long-bootstrap-secret-for-tests-0123456789';
const auth = { 'x-web-bootstrap-secret': SECRET };
const ID = '11111111-1111-4111-8111-111111111111';

async function app(over: Record<string, unknown> = {}) {
  const meetings = {
    list: vi.fn(async () => ({ open: [], recent: [] })), get: vi.fn(async () => ({ id: 'm' })), start: vi.fn(async () => ({ id: 'm' })),
    saveNotes: vi.fn(async () => ({ id: 'm' })), close: vi.fn(async () => ({ id: 'm', nodeId: 'n', rating: 8 })), discard: vi.fn(async () => undefined), ...over,
  };
  const a = Fastify();
  await a.register(ventureMeetingRoutes, { logger, meetings: meetings as never, webAppBootstrapSecret: SECRET, sessions: new Map() as SessionStore });
  return { a, meetings };
}

describe('/api/ventures meetings', () => {
  it('refuses every route without the owner session, before touching the store', async () => {
    const { a, meetings } = await app();
    for (const [method, url] of [
      ['GET', `/api/ventures/nodes/${ID}/meetings`], ['POST', `/api/ventures/nodes/${ID}/meetings`], ['GET', `/api/ventures/meetings/${ID}`],
      ['PATCH', `/api/ventures/meetings/${ID}`], ['POST', `/api/ventures/meetings/${ID}/close`], ['DELETE', `/api/ventures/meetings/${ID}`],
    ] as const) {
      expect((await a.inject({ method, url, payload: method === 'PATCH' || method === 'POST' ? { rating: 5 } : undefined })).statusCode, `${method} ${url}`).toBe(401);
    }
    for (const fn of Object.values(meetings)) expect(fn).not.toHaveBeenCalled();
  });

  it('lists, starts and reads meetings', async () => {
    const { a, meetings } = await app();
    const got = await a.inject({ method: 'GET', url: `/api/ventures/nodes/${ID}/meetings`, headers: auth });
    expect([got.json(), got.headers['cache-control']]).toEqual([{ open: [], recent: [] }, 'no-store']);
    expect(meetings.list).toHaveBeenCalledWith(ID);
    const made = await a.inject({ method: 'POST', url: `/api/ventures/nodes/${ID}/meetings`, headers: auth });
    expect([made.statusCode, made.json()]).toEqual([201, { meeting: { id: 'm' } }]);
    expect(meetings.start).toHaveBeenLastCalledWith(ID, undefined, undefined);
    await a.inject({ method: 'POST', url: `/api/ventures/nodes/${ID}/meetings`, headers: auth, payload: { kind: 'quarterly', reviewQuarter: '2031-01-01', held_on: 'x' } });
    expect(meetings.start).toHaveBeenLastCalledWith(ID, 'quarterly', '2031-01-01');
    expect((await a.inject({ method: 'GET', url: `/api/ventures/meetings/${ID}`, headers: auth })).json()).toEqual({ meeting: { id: 'm' } });
  });

  it('keeps notes, closes with a rating, and throws away an open meeting', async () => {
    const { a, meetings } = await app();
    await a.inject({ method: 'PATCH', url: `/api/ventures/meetings/${ID}`, headers: auth, payload: { notes: { checkin: 'hi' }, rating: 9, status: 'closed' } });
    expect(meetings.saveNotes).toHaveBeenCalledWith(ID, { checkin: 'hi' }, undefined);
    await a.inject({ method: 'PATCH', url: `/api/ventures/meetings/${ID}`, headers: auth, payload: { health: { vision: 4 } } });
    expect(meetings.saveNotes).toHaveBeenLastCalledWith(ID, undefined, { vision: 4 });
    const closed = await a.inject({ method: 'POST', url: `/api/ventures/meetings/${ID}/close`, headers: auth, payload: { rating: 8, snapshot: {} } });
    expect(closed.json()).toEqual({ meeting: { id: 'm', nodeId: 'n', rating: 8 } });
    expect(meetings.close).toHaveBeenCalledWith(ID, 8);
    expect((await a.inject({ method: 'DELETE', url: `/api/ventures/meetings/${ID}`, headers: auth })).json()).toEqual({ ok: true });
    expect(meetings.discard).toHaveBeenCalledWith(ID);
  });

  it('refuses an id that is not one', async () => {
    const { a, meetings } = await app();
    for (const [method, url] of [['GET', '/api/ventures/nodes/nope/meetings'], ['GET', '/api/ventures/meetings/nope'], ['POST', '/api/ventures/meetings/nope/close'], ['DELETE', '/api/ventures/meetings/nope']] as const) {
      expect((await a.inject({ method, url, headers: auth, payload: method === 'POST' ? {} : undefined })).statusCode, url).toBe(400);
    }
    expect(meetings.list).not.toHaveBeenCalled();
  });

  it('maps the store\'s refusals to a status with its words, and hides anything else', async () => {
    const { a } = await app({
      start: vi.fn(async () => { throw new VentureError('A meeting is already open', 'conflict'); }),
      get: vi.fn(async () => { throw new VentureError('No such meeting', 'not_found'); }),
      close: vi.fn(async () => { throw new VentureError('Rate the meeting from 1 to 10'); }),
      discard: vi.fn(async () => { throw new Error('connection refused to 10.0.0.5'); }),
    });
    expect((await a.inject({ method: 'POST', url: `/api/ventures/nodes/${ID}/meetings`, headers: auth })).statusCode).toBe(409);
    expect((await a.inject({ method: 'GET', url: `/api/ventures/meetings/${ID}`, headers: auth })).statusCode).toBe(404);
    const bad = await a.inject({ method: 'POST', url: `/api/ventures/meetings/${ID}/close`, headers: auth, payload: {} });
    expect([bad.statusCode, bad.json()]).toEqual([400, { error: 'Rate the meeting from 1 to 10' }]);
    const broken = await a.inject({ method: 'DELETE', url: `/api/ventures/meetings/${ID}`, headers: auth });
    expect([broken.statusCode, broken.json()]).toEqual([500, { error: 'Internal error' }]);
  });
});
