import { describe, it, expect, vi } from 'vitest';
import Fastify from 'fastify';
import { ventureRoutes } from '../../../../src/channels/http/routes/ventures.js';
import { VentureError } from '../../../../src/ventures/venture-error.js';
import type { Logger } from '../../../../src/logger.js';
import type { SessionStore } from '../../../../src/channels/http/session-auth.js';

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as unknown as Logger;
const SECRET = 'a-long-bootstrap-secret-for-tests-0123456789';
const auth = { 'x-web-bootstrap-secret': SECRET };
const ID = '11111111-1111-4111-8111-111111111111';

async function app(nodeOver: Record<string, unknown> = {}, visionOver: Record<string, unknown> = {}) {
  const nodes = {
    list: vi.fn(async () => []), get: vi.fn(async () => ({ id: ID })), create: vi.fn(async () => ({ id: ID })), update: vi.fn(async () => ({ id: ID })),
    archive: vi.fn(async () => ({ id: ID })), restore: vi.fn(async () => ({ id: ID })), ...nodeOver,
  };
  const vision = {
    get: vi.fn(async () => ({ current: null, draft: null, history: [] })), getVersion: vi.fn(async () => ({ version: 2 })),
    saveDraft: vi.fn(async () => ({ revision: 2 })), discardDraft: vi.fn(async () => undefined), adopt: vi.fn(async () => ({ version: 3 })), ...visionOver,
  };
  const a = Fastify();
  await a.register(ventureRoutes, { logger, nodes: nodes as never, vision: vision as never, webAppBootstrapSecret: SECRET, sessions: new Map() as SessionStore });
  return { a, nodes, vision };
}

describe('/api/ventures', () => {
  it('refuses every route without the owner session, before touching a store', async () => {
    const { a, nodes, vision } = await app();
    for (const [method, url] of [
      ['GET', '/api/ventures/nodes'], ['POST', '/api/ventures/nodes'], ['PATCH', `/api/ventures/nodes/${ID}`],
      ['POST', `/api/ventures/nodes/${ID}/archive`], ['POST', `/api/ventures/nodes/${ID}/restore`],
      ['GET', `/api/ventures/nodes/${ID}/vision`], ['GET', `/api/ventures/nodes/${ID}/vision/versions/1`],
      ['PUT', `/api/ventures/nodes/${ID}/vision/draft`], ['DELETE', `/api/ventures/nodes/${ID}/vision/draft`], ['POST', `/api/ventures/nodes/${ID}/vision/adopt`],
    ] as const) {
      expect((await a.inject({ method, url, payload: method === 'DELETE' || method === 'GET' ? undefined : { name: 'x' } })).statusCode, `${method} ${url}`).toBe(401);
    }
    for (const fn of [...Object.values(nodes), ...Object.values(vision)]) expect(fn).not.toHaveBeenCalled();
  });

  it('lists the businesses, with archived ones only when asked', async () => {
    const { a, nodes } = await app();
    const got = await a.inject({ method: 'GET', url: '/api/ventures/nodes', headers: auth });
    expect([got.json(), got.headers['cache-control']]).toEqual([{ nodes: [] }, 'no-store']);
    expect(nodes.list).toHaveBeenLastCalledWith(false);
    await a.inject({ method: 'GET', url: '/api/ventures/nodes?includeArchived=1', headers: auth });
    expect(nodes.list).toHaveBeenLastCalledWith(true);
  });

  it('creates a business passing on only the fields of one, and changes only the fields sent', async () => {
    const { a, nodes } = await app();
    const made = await a.inject({ method: 'POST', url: '/api/ventures/nodes', headers: auth, payload: { name: 'Acme', parentId: ID, archivedAt: 'now' } });
    expect(made.statusCode).toBe(201);
    expect(nodes.create).toHaveBeenCalledWith({ parentId: ID, name: 'Acme', kind: undefined, timezone: undefined, fiscalYearStartMonth: undefined });
    await a.inject({ method: 'PATCH', url: `/api/ventures/nodes/${ID}`, headers: auth, payload: { parentId: null, id: 'other' } });
    expect(nodes.update).toHaveBeenCalledWith(ID, { parentId: null });
    expect((await a.inject({ method: 'PATCH', url: '/api/ventures/nodes/nope', headers: auth, payload: {} })).statusCode).toBe(400);
  });

  it('archives and restores', async () => {
    const { a, nodes } = await app();
    expect((await a.inject({ method: 'POST', url: `/api/ventures/nodes/${ID}/archive`, headers: auth })).json()).toEqual({ node: { id: ID } });
    await a.inject({ method: 'POST', url: `/api/ventures/nodes/${ID}/restore`, headers: auth });
    expect(nodes.archive).toHaveBeenCalledWith(ID);
    expect(nodes.restore).toHaveBeenCalledWith(ID);
  });

  it('maps a store\'s refusal to a status and says why, and hides anything else', async () => {
    const { a } = await app({
      create: vi.fn(async () => { throw new VentureError('Give the business a name'); }),
      update: vi.fn(async () => { throw new VentureError('No such business', 'not_found'); }),
      archive: vi.fn(async () => { throw new VentureError('Archive the businesses under it first', 'conflict'); }),
      restore: vi.fn(async () => { throw new Error('connection refused to 10.0.0.5'); }),
    });
    const bad = await a.inject({ method: 'POST', url: '/api/ventures/nodes', headers: auth, payload: {} });
    expect([bad.statusCode, bad.json()]).toEqual([400, { error: 'Give the business a name' }]);
    expect((await a.inject({ method: 'PATCH', url: `/api/ventures/nodes/${ID}`, headers: auth, payload: { name: 'x' } })).statusCode).toBe(404);
    expect((await a.inject({ method: 'POST', url: `/api/ventures/nodes/${ID}/archive`, headers: auth })).statusCode).toBe(409);
    const broken = await a.inject({ method: 'POST', url: `/api/ventures/nodes/${ID}/restore`, headers: auth });
    expect([broken.statusCode, broken.json()]).toEqual([500, { error: 'Internal error' }]);
  });

  it('reads the vision and one version, refusing a version that is not a number', async () => {
    const { a, vision } = await app();
    expect((await a.inject({ method: 'GET', url: `/api/ventures/nodes/${ID}/vision`, headers: auth })).json()).toEqual({ current: null, draft: null, history: [] });
    expect((await a.inject({ method: 'GET', url: `/api/ventures/nodes/${ID}/vision/versions/2`, headers: auth })).json()).toEqual({ version: { version: 2 } });
    expect(vision.getVersion).toHaveBeenCalledWith(ID, 2);
    await a.inject({ method: 'GET', url: `/api/ventures/nodes/${ID}/vision/versions/abc`, headers: auth });
    expect(vision.getVersion).toHaveBeenLastCalledWith(ID, 0);
  });

  it('saves, discards and adopts a draft, passing on the revision the editor saw', async () => {
    const { a, vision } = await app();
    const saved = await a.inject({ method: 'PUT', url: `/api/ventures/nodes/${ID}/vision/draft`, headers: auth, payload: { content: { coreFocus: { purpose: 'p' } }, expectedRevision: 1 } });
    expect(saved.json()).toEqual({ draft: { revision: 2 } });
    expect(vision.saveDraft).toHaveBeenCalledWith(ID, { coreFocus: { purpose: 'p' } }, 1);
    expect((await a.inject({ method: 'DELETE', url: `/api/ventures/nodes/${ID}/vision/draft`, headers: auth })).json()).toEqual({ ok: true });
    const adopted = await a.inject({ method: 'POST', url: `/api/ventures/nodes/${ID}/vision/adopt`, headers: auth, payload: { expectedRevision: 2 } });
    expect(adopted.json()).toEqual({ current: { version: 3 } });
    expect(vision.adopt).toHaveBeenCalledWith(ID, 2);
  });

  it('turns a stale draft into a conflict the editor can show', async () => {
    const { a } = await app({}, { saveDraft: vi.fn(async () => { throw new VentureError('The draft changed since you opened it.', 'conflict'); }) });
    const res = await a.inject({ method: 'PUT', url: `/api/ventures/nodes/${ID}/vision/draft`, headers: auth, payload: { content: {}, expectedRevision: 1 } });
    expect([res.statusCode, res.json()]).toEqual([409, { error: 'The draft changed since you opened it.' }]);
  });
});
