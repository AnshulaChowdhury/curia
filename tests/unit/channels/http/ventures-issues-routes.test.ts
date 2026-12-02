import { describe, it, expect, vi } from 'vitest';
import Fastify from 'fastify';
import { ventureIssueRoutes } from '../../../../src/channels/http/routes/ventures-issues.js';
import { VentureError } from '../../../../src/ventures/venture-error.js';
import type { Logger } from '../../../../src/logger.js';
import type { SessionStore } from '../../../../src/channels/http/session-auth.js';

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as unknown as Logger;
const SECRET = 'a-long-bootstrap-secret-for-tests-0123456789';
const auth = { 'x-web-bootstrap-secret': SECRET };
const ID = '11111111-1111-4111-8111-111111111111';

async function app(over: Record<string, unknown> = {}) {
  const issues = {
    list: vi.fn(async () => []), create: vi.fn(async () => ({ id: 'i' })), update: vi.fn(async () => ({ id: 'i' })),
    move: vi.fn(async () => []), escalate: vi.fn(async () => ({ id: 'i', nodeId: 'n' })), ...over,
  };
  const traction = { createTask: vi.fn(async () => ({ taskId: 't' })) };
  const a = Fastify();
  await a.register(ventureIssueRoutes, { logger, issues: issues as never, traction: traction as never, webAppBootstrapSecret: SECRET, sessions: new Map() as SessionStore });
  return { a, issues, traction };
}

describe('/api/ventures issues', () => {
  it('refuses every route without the owner session, before touching a store', async () => {
    const { a, issues, traction } = await app();
    for (const [method, url] of [
      ['GET', `/api/ventures/nodes/${ID}/issues`], ['POST', `/api/ventures/nodes/${ID}/issues`], ['PATCH', `/api/ventures/issues/${ID}`],
      ['POST', `/api/ventures/issues/${ID}/move`], ['POST', `/api/ventures/issues/${ID}/escalate`], ['POST', `/api/ventures/issues/${ID}/todos`],
    ] as const) {
      expect((await a.inject({ method, url, payload: method === 'GET' ? undefined : { title: 'x' } })).statusCode, `${method} ${url}`).toBe(401);
    }
    for (const fn of [...Object.values(issues), traction.createTask]) expect(fn).not.toHaveBeenCalled();
  });

  it('lists, creates and changes issues, passing on only the fields of one', async () => {
    const { a, issues } = await app();
    const got = await a.inject({ method: 'GET', url: `/api/ventures/nodes/${ID}/issues`, headers: auth });
    expect([got.json(), got.headers['cache-control']]).toEqual([{ issues: [] }, 'no-store']);
    const made = await a.inject({ method: 'POST', url: `/api/ventures/nodes/${ID}/issues`, headers: auth, payload: { title: 'Late', horizon: 'long_term', status: 'solved', node_id: 'x' } });
    expect(made.statusCode).toBe(201);
    expect(issues.create).toHaveBeenCalledWith(ID, { title: 'Late', horizon: 'long_term' });
    await a.inject({ method: 'PATCH', url: `/api/ventures/issues/${ID}`, headers: auth, payload: { rootCause: 'One carrier', status: 'solved', rank: 0, nodeId: 'x' } });
    expect(issues.update).toHaveBeenCalledWith(ID, { rootCause: 'One carrier', status: 'solved' });
  });

  it('moves, escalates, and makes a to-do from an issue', async () => {
    const { a, issues, traction } = await app();
    expect((await a.inject({ method: 'POST', url: `/api/ventures/issues/${ID}/move`, headers: auth, payload: { direction: 'up' } })).json()).toEqual({ issues: [] });
    expect(issues.move).toHaveBeenCalledWith(ID, 'up');
    expect((await a.inject({ method: 'POST', url: `/api/ventures/issues/${ID}/escalate`, headers: auth })).json()).toEqual({ issue: { id: 'i', nodeId: 'n' } });
    const todo = await a.inject({ method: 'POST', url: `/api/ventures/issues/${ID}/todos`, headers: auth, payload: { title: 'Call', owner: 'curia', manual_only: false } });
    expect(todo.statusCode).toBe(201);
    expect(traction.createTask).toHaveBeenCalledWith({ issueId: ID }, { title: 'Call', owner: 'curia' });
  });

  it('refuses an id that is not one', async () => {
    const { a, issues } = await app();
    for (const [method, url] of [['GET', '/api/ventures/nodes/nope/issues'], ['PATCH', '/api/ventures/issues/nope'], ['POST', '/api/ventures/issues/nope/escalate'], ['POST', '/api/ventures/issues/nope/todos']] as const) {
      expect((await a.inject({ method, url, headers: auth, payload: method === 'GET' ? undefined : {} })).statusCode, url).toBe(400);
    }
    expect(issues.list).not.toHaveBeenCalled();
  });

  it('maps the store\'s refusals to a status with its words, and hides anything else', async () => {
    const { a } = await app({
      create: vi.fn(async () => { throw new VentureError('Give the issue a title'); }),
      update: vi.fn(async () => { throw new VentureError('No such issue', 'not_found'); }),
      escalate: vi.fn(async () => { throw new VentureError('There is no business above this one to hand it to', 'conflict'); }),
      move: vi.fn(async () => { throw new Error('connection refused to 10.0.0.5'); }),
    });
    const bad = await a.inject({ method: 'POST', url: `/api/ventures/nodes/${ID}/issues`, headers: auth, payload: {} });
    expect([bad.statusCode, bad.json()]).toEqual([400, { error: 'Give the issue a title' }]);
    expect((await a.inject({ method: 'PATCH', url: `/api/ventures/issues/${ID}`, headers: auth, payload: {} })).statusCode).toBe(404);
    expect((await a.inject({ method: 'POST', url: `/api/ventures/issues/${ID}/escalate`, headers: auth })).statusCode).toBe(409);
    const broken = await a.inject({ method: 'POST', url: `/api/ventures/issues/${ID}/move`, headers: auth, payload: { direction: 'up' } });
    expect([broken.statusCode, broken.json()]).toEqual([500, { error: 'Internal error' }]);
  });
});
