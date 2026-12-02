import { describe, it, expect, vi } from 'vitest';
import Fastify from 'fastify';
import { ventureTractionRoutes } from '../../../../src/channels/http/routes/ventures-traction.js';
import { VentureError } from '../../../../src/ventures/venture-error.js';
import type { Logger } from '../../../../src/logger.js';
import type { SessionStore } from '../../../../src/channels/http/session-auth.js';

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as unknown as Logger;
const SECRET = 'a-long-bootstrap-secret-for-tests-0123456789';
const auth = { 'x-web-bootstrap-secret': SECRET };
const ID = '11111111-1111-4111-8111-111111111111';

async function app(over: Record<string, unknown> = {}) {
  const traction = {
    traction: vi.fn(async () => ({ goals: [] })), todos: vi.fn(async () => []),
    createGoal: vi.fn(async () => ({ id: 'g' })), updateGoal: vi.fn(async () => ({ id: 'g' })),
    createRock: vi.fn(async () => ({ id: 'r' })), updateRock: vi.fn(async () => ({ id: 'r' })), carryRock: vi.fn(async () => ({ rock: { id: 'r2' }, movedTasks: 2 })),
    createTask: vi.fn(async () => ({ taskId: 't' })), updateTask: vi.fn(async () => ({ taskId: 't' })), ...over,
  };
  const a = Fastify();
  await a.register(ventureTractionRoutes, { logger, traction: traction as never, webAppBootstrapSecret: SECRET, sessions: new Map() as SessionStore });
  return { a, traction };
}

describe('/api/ventures goals, rocks and tasks', () => {
  it('refuses every route without the owner session, before touching the store', async () => {
    const { a, traction } = await app();
    for (const [method, url] of [
      ['GET', `/api/ventures/nodes/${ID}/traction`], ['GET', `/api/ventures/nodes/${ID}/todos`],
      ['POST', `/api/ventures/nodes/${ID}/goals`], ['PATCH', `/api/ventures/goals/${ID}`],
      ['POST', `/api/ventures/nodes/${ID}/rocks`], ['PATCH', `/api/ventures/rocks/${ID}`],
      ['POST', `/api/ventures/rocks/${ID}/tasks`], ['POST', `/api/ventures/rocks/${ID}/carry`], ['POST', `/api/ventures/goals/${ID}/tasks`],
      ['POST', `/api/ventures/nodes/${ID}/todos`], ['PATCH', `/api/ventures/tasks/${ID}`],
    ] as const) {
      expect((await a.inject({ method, url, payload: method === 'GET' ? undefined : { title: 'x' } })).statusCode, `${method} ${url}`).toBe(401);
    }
    for (const fn of Object.values(traction)) expect(fn).not.toHaveBeenCalled();
  });

  it('reads a quarter, and the businesses below only when asked', async () => {
    const { a, traction } = await app();
    const got = await a.inject({ method: 'GET', url: `/api/ventures/nodes/${ID}/traction?quarter=2031-04-01&below=1`, headers: auth });
    expect([got.statusCode, got.headers['cache-control']]).toEqual([200, 'no-store']);
    expect(traction.traction).toHaveBeenLastCalledWith(ID, '2031-04-01', true);
    await a.inject({ method: 'GET', url: `/api/ventures/nodes/${ID}/traction`, headers: auth });
    expect(traction.traction).toHaveBeenLastCalledWith(ID, undefined, false);
    expect((await a.inject({ method: 'GET', url: `/api/ventures/nodes/${ID}/todos`, headers: auth })).json()).toEqual({ todos: [] });
  });

  it('passes on only the fields of a goal, a rock or a task, and only those sent', async () => {
    const { a, traction } = await app();
    const made = await a.inject({ method: 'POST', url: `/api/ventures/nodes/${ID}/goals`, headers: auth, payload: { title: 'Grow', owner: 'owner', targetDate: '2031-12-31', node_id: 'other', id: 'x' } });
    expect(made.statusCode).toBe(201);
    expect(traction.createGoal).toHaveBeenCalledWith(ID, { title: 'Grow', owner: 'owner', targetDate: '2031-12-31' });
    await a.inject({ method: 'PATCH', url: `/api/ventures/rocks/${ID}`, headers: auth, payload: { goalId: null, nodeId: 'other' } });
    expect(traction.updateRock).toHaveBeenCalledWith(ID, { goalId: null });
    await a.inject({ method: 'POST', url: `/api/ventures/rocks/${ID}/tasks`, headers: auth, payload: { title: 'Brief', owner: 'curia', manual_only: false } });
    expect(traction.createTask).toHaveBeenLastCalledWith({ rockId: ID }, { title: 'Brief', owner: 'curia' });
    await a.inject({ method: 'POST', url: `/api/ventures/goals/${ID}/tasks`, headers: auth, payload: { title: 'Review', owner: 'owner' } });
    expect(traction.createTask).toHaveBeenLastCalledWith({ goalId: ID }, { title: 'Review', owner: 'owner' });
    await a.inject({ method: 'POST', url: `/api/ventures/nodes/${ID}/todos`, headers: auth, payload: { title: 'Call', owner: 'owner', dueOn: '2031-01-02' } });
    expect(traction.createTask).toHaveBeenLastCalledWith({ todoNodeId: ID }, { title: 'Call', owner: 'owner', dueOn: '2031-01-02' });
    await a.inject({ method: 'PATCH', url: `/api/ventures/tasks/${ID}`, headers: auth, payload: { status: 'done', owner: 'curia', source: 'agent' } });
    expect(traction.updateTask).toHaveBeenCalledWith(ID, { status: 'done', owner: 'curia' });
  });

  it('carries a rock on into the next quarter', async () => {
    const { a, traction } = await app();
    const res = await a.inject({ method: 'POST', url: `/api/ventures/rocks/${ID}/carry`, headers: auth });
    expect([res.statusCode, res.json()]).toEqual([201, { rock: { id: 'r2' }, movedTasks: 2 }]);
    expect(traction.carryRock).toHaveBeenCalledWith(ID);
  });

  it('refuses an id that is not one', async () => {
    const { a, traction } = await app();
    for (const [method, url] of [['GET', '/api/ventures/nodes/nope/traction'], ['PATCH', '/api/ventures/goals/nope'], ['PATCH', '/api/ventures/rocks/nope'], ['POST', '/api/ventures/rocks/nope/tasks'], ['PATCH', '/api/ventures/tasks/nope']] as const) {
      expect((await a.inject({ method, url, headers: auth, payload: method === 'GET' ? undefined : {} })).statusCode, url).toBe(400);
    }
    expect(traction.traction).not.toHaveBeenCalled();
  });

  it('maps the store\'s refusals to a status with its words, and hides anything else', async () => {
    const { a } = await app({
      createRock: vi.fn(async () => { throw new VentureError('The due date must fall within the quarter'); }),
      updateRock: vi.fn(async () => { throw new VentureError('No such rock', 'not_found'); }),
      createTask: vi.fn(async () => { throw new VentureError('That rock was dropped', 'conflict'); }),
      updateTask: vi.fn(async () => { throw new Error('connection refused to 10.0.0.5'); }),
    });
    const bad = await a.inject({ method: 'POST', url: `/api/ventures/nodes/${ID}/rocks`, headers: auth, payload: {} });
    expect([bad.statusCode, bad.json()]).toEqual([400, { error: 'The due date must fall within the quarter' }]);
    expect((await a.inject({ method: 'PATCH', url: `/api/ventures/rocks/${ID}`, headers: auth, payload: {} })).statusCode).toBe(404);
    expect((await a.inject({ method: 'POST', url: `/api/ventures/rocks/${ID}/tasks`, headers: auth, payload: {} })).statusCode).toBe(409);
    const broken = await a.inject({ method: 'PATCH', url: `/api/ventures/tasks/${ID}`, headers: auth, payload: {} });
    expect([broken.statusCode, broken.json()]).toEqual([500, { error: 'Internal error' }]);
  });
});
