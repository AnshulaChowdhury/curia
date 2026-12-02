import { describe, it, expect, vi } from 'vitest';
import Fastify from 'fastify';
import { ventureScorecardRoutes } from '../../../../src/channels/http/routes/ventures-scorecard.js';
import { VentureError } from '../../../../src/ventures/venture-error.js';
import type { Logger } from '../../../../src/logger.js';
import type { SessionStore } from '../../../../src/channels/http/session-auth.js';

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as unknown as Logger;
const SECRET = 'a-long-bootstrap-secret-for-tests-0123456789';
const auth = { 'x-web-bootstrap-secret': SECRET };
const ID = '11111111-1111-4111-8111-111111111111';
const WEEK = '2031-04-07';

async function app(over: Record<string, unknown> = {}) {
  const scorecard = {
    scorecard: vi.fn(async () => ({ rows: [] })), createMeasurable: vi.fn(async () => ({ id: 'm' })), updateMeasurable: vi.fn(async () => ({ id: 'm' })),
    archiveMeasurable: vi.fn(async () => ({ id: 'm' })), restoreMeasurable: vi.fn(async () => ({ id: 'm' })), setValue: vi.fn(async () => ({ value: 5 })),
    setMembers: vi.fn(async () => ({ id: 'm' })), raiseIssue: vi.fn(async () => ({ id: 'i' })), ...over,
  };
  const a = Fastify();
  await a.register(ventureScorecardRoutes, { logger, scorecard: scorecard as never, webAppBootstrapSecret: SECRET, sessions: new Map() as SessionStore });
  return { a, scorecard };
}

describe('/api/ventures scorecard', () => {
  it('refuses every route without the owner session, before touching the store', async () => {
    const { a, scorecard } = await app();
    for (const [method, url] of [
      ['GET', `/api/ventures/nodes/${ID}/scorecard`], ['POST', `/api/ventures/nodes/${ID}/measurables`], ['PATCH', `/api/ventures/measurables/${ID}`],
      ['POST', `/api/ventures/measurables/${ID}/archive`], ['POST', `/api/ventures/measurables/${ID}/restore`],
      ['PUT', `/api/ventures/measurables/${ID}/values/${WEEK}`], ['PUT', `/api/ventures/measurables/${ID}/members`], ['POST', `/api/ventures/measurables/${ID}/issue`],
    ] as const) {
      expect((await a.inject({ method, url, payload: method === 'GET' ? undefined : { value: 1 } })).statusCode, `${method} ${url}`).toBe(401);
    }
    for (const fn of Object.values(scorecard)) expect(fn).not.toHaveBeenCalled();
  });

  it('reads the scorecard for the weeks and ending asked, and with defaults when none', async () => {
    const { a, scorecard } = await app();
    const got = await a.inject({ method: 'GET', url: `/api/ventures/nodes/${ID}/scorecard?weeks=8&ending=${WEEK}`, headers: auth });
    expect([got.statusCode, got.headers['cache-control']]).toEqual([200, 'no-store']);
    expect(scorecard.scorecard).toHaveBeenLastCalledWith(ID, '8', WEEK);
    await a.inject({ method: 'GET', url: `/api/ventures/nodes/${ID}/scorecard`, headers: auth });
    expect(scorecard.scorecard).toHaveBeenLastCalledWith(ID, undefined, undefined);
  });

  it('passes on only the fields of a measurable, and members only when it is made', async () => {
    const { a, scorecard } = await app();
    const made = await a.inject({ method: 'POST', url: `/api/ventures/nodes/${ID}/measurables`, headers: auth, payload: { name: 'Sales', unit: 'count', owner: 'owner', memberIds: [ID], source_kind: 'manual', nodeId: 'x' } });
    expect(made.statusCode).toBe(201);
    expect(scorecard.createMeasurable).toHaveBeenCalledWith(ID, { name: 'Sales', unit: 'count', owner: 'owner', memberIds: [ID] });
    await a.inject({ method: 'PATCH', url: `/api/ventures/measurables/${ID}`, headers: auth, payload: { target: 5, memberIds: [ID], archivedAt: null } });
    expect(scorecard.updateMeasurable).toHaveBeenCalledWith(ID, { target: 5 });
    await a.inject({ method: 'POST', url: `/api/ventures/measurables/${ID}/archive`, headers: auth });
    await a.inject({ method: 'POST', url: `/api/ventures/measurables/${ID}/restore`, headers: auth });
    expect(scorecard.archiveMeasurable).toHaveBeenCalledWith(ID);
    expect(scorecard.restoreMeasurable).toHaveBeenCalledWith(ID);
  });

  it('types in a number, or clears the week with null, and refuses a body that says neither', async () => {
    const { a, scorecard } = await app();
    expect((await a.inject({ method: 'PUT', url: `/api/ventures/measurables/${ID}/values/${WEEK}`, headers: auth, payload: { value: 12.5 } })).json()).toEqual({ cell: { value: 5 } });
    expect(scorecard.setValue).toHaveBeenLastCalledWith(ID, WEEK, 12.5);
    await a.inject({ method: 'PUT', url: `/api/ventures/measurables/${ID}/values/${WEEK}`, headers: auth, payload: { value: null } });
    expect(scorecard.setValue).toHaveBeenLastCalledWith(ID, WEEK, null);
    await a.inject({ method: 'PUT', url: `/api/ventures/measurables/${ID}/values/${WEEK}`, headers: auth, payload: { value: 0 } });
    expect(scorecard.setValue).toHaveBeenLastCalledWith(ID, WEEK, 0);
    scorecard.setValue.mockClear();
    const empty = await a.inject({ method: 'PUT', url: `/api/ventures/measurables/${ID}/values/${WEEK}`, headers: auth, payload: {} });
    expect([empty.statusCode, empty.json()]).toEqual([400, { error: 'value is required: a number, or null to clear the week' }]);
    expect(scorecard.setValue).not.toHaveBeenCalled();
  });

  it('sets what a roll-up adds up, and raises an issue about a week', async () => {
    const { a, scorecard } = await app();
    await a.inject({ method: 'PUT', url: `/api/ventures/measurables/${ID}/members`, headers: auth, payload: { memberIds: [ID], name: 'x' } });
    expect(scorecard.setMembers).toHaveBeenCalledWith(ID, [ID]);
    const raised = await a.inject({ method: 'POST', url: `/api/ventures/measurables/${ID}/issue`, headers: auth, payload: { week: WEEK } });
    expect(raised.statusCode).toBe(201);
    expect(scorecard.raiseIssue).toHaveBeenCalledWith(ID, WEEK);
  });

  it('refuses an id that is not one', async () => {
    const { a, scorecard } = await app();
    for (const [method, url] of [['GET', '/api/ventures/nodes/nope/scorecard'], ['PATCH', '/api/ventures/measurables/nope'], ['PUT', `/api/ventures/measurables/nope/values/${WEEK}`], ['POST', '/api/ventures/measurables/nope/issue']] as const) {
      expect((await a.inject({ method, url, headers: auth, payload: method === 'GET' ? undefined : { value: 1 } })).statusCode, url).toBe(400);
    }
    expect(scorecard.scorecard).not.toHaveBeenCalled();
  });

  it('maps the store\'s refusals to a status with its words, and hides anything else', async () => {
    const { a } = await app({
      createMeasurable: vi.fn(async () => { throw new VentureError('Give the measurable a name'); }),
      updateMeasurable: vi.fn(async () => { throw new VentureError('No such measurable', 'not_found'); }),
      setValue: vi.fn(async () => { throw new VentureError('A roll-up adds up the businesses below it.', 'conflict'); }),
      raiseIssue: vi.fn(async () => { throw new Error('connection refused to 10.0.0.5'); }),
    });
    const bad = await a.inject({ method: 'POST', url: `/api/ventures/nodes/${ID}/measurables`, headers: auth, payload: {} });
    expect([bad.statusCode, bad.json()]).toEqual([400, { error: 'Give the measurable a name' }]);
    expect((await a.inject({ method: 'PATCH', url: `/api/ventures/measurables/${ID}`, headers: auth, payload: {} })).statusCode).toBe(404);
    expect((await a.inject({ method: 'PUT', url: `/api/ventures/measurables/${ID}/values/${WEEK}`, headers: auth, payload: { value: 1 } })).statusCode).toBe(409);
    const broken = await a.inject({ method: 'POST', url: `/api/ventures/measurables/${ID}/issue`, headers: auth, payload: { week: WEEK } });
    expect([broken.statusCode, broken.json()]).toEqual([500, { error: 'Internal error' }]);
  });
});
