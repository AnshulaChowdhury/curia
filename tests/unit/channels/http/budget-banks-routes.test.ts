import { describe, it, expect, vi } from 'vitest';
import Fastify from 'fastify';
import { budgetBanksRoutes } from '../../../../src/channels/http/routes/budget-banks.js';
import { PlaidError } from '../../../../src/budget/plaid-client.js';
import { BudgetError } from '../../../../src/budget/budget-store.js';
import { DuplicateAccountsError } from '../../../../src/budget/bank-sync.js';
import type { Logger } from '../../../../src/logger.js';
import type { SessionStore } from '../../../../src/channels/http/session-auth.js';

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as unknown as Logger;
const SECRET = 'a-long-bootstrap-secret-for-tests-0123456789';
const auth = { 'x-web-bootstrap-secret': SECRET };
const ID = '11111111-1111-4111-8111-111111111111';

async function app(over: Record<string, unknown> = {}, bus?: { publish: ReturnType<typeof vi.fn> }) {
  const link = { id: ID, institution: 'Invented Bank', status: 'active', lastError: null, lastSyncedAt: null, accounts: [] };
  const sync = { list: vi.fn(async () => [link]), connect: vi.fn(async () => ({ link, notice: null })), linkToken: vi.fn(async () => 'link-sandbox-1'), reconnectToken: vi.fn(async () => 'link-sandbox-update'), syncOne: vi.fn(async () => 3), syncAll: vi.fn(async () => undefined), remove: vi.fn(async () => true), ...over };
  const plaid = { configured: vi.fn(async () => true) };
  const saved = { id: ID, name: 'Sam', lastFour: '0123' };
  const phones = { list: vi.fn(async () => [saved]), save: vi.fn(async () => saved), remove: vi.fn(async () => true) };
  const a = Fastify();
  await a.register(budgetBanksRoutes, { logger, sync: sync as never, plaid, phones, webAppBootstrapSecret: SECRET, sessions: { verify: () => null } as unknown as SessionStore, ...(bus ? { bus: bus as never } : {}) });
  return { a, sync, plaid, phones };
}

describe('/api/budget/banks', () => {
  it('refuses every route without the owner session, before touching Plaid or the store', async () => {
    const { a, sync, plaid, phones } = await app();
    for (const [method, url] of [
      ['GET', '/api/budget/banks'], ['POST', '/api/budget/banks/link-token'], ['POST', '/api/budget/banks'],
      ['POST', `/api/budget/banks/${ID}/link-token`], ['POST', '/api/budget/banks/sync'], ['POST', `/api/budget/banks/${ID}/sync`], ['DELETE', `/api/budget/banks/${ID}`],
      ['GET', '/api/budget/banks/phones'], ['POST', '/api/budget/banks/phones'], ['DELETE', `/api/budget/banks/phones/${ID}`],
      ['POST', '/api/budget/banks/link-exit'],
    ] as const) {
      expect((await a.inject({ method, url, payload: {} })).statusCode, `${method} ${url}`).toBe(401);
    }
    for (const fn of [...Object.values(sync), ...Object.values(plaid), ...Object.values(phones)]) expect(fn).not.toHaveBeenCalled();
  });

  it('lists the links and whether Plaid is set up', async () => {
    const { a } = await app();
    const res = await a.inject({ method: 'GET', url: '/api/budget/banks', headers: auth });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.json()).toMatchObject({ configured: true, links: [{ id: ID, institution: 'Invented Bank' }] });
  });

  it('returns a link token, and connects with a public token', async () => {
    const { a, sync } = await app();
    expect((await a.inject({ method: 'POST', url: '/api/budget/banks/link-token', headers: auth })).json()).toEqual({ linkToken: 'link-sandbox-1' });
    const res = await a.inject({ method: 'POST', url: '/api/budget/banks', headers: auth, payload: { publicToken: 'public-sandbox-abc123', institution: 'Invented Bank' } });
    expect(res.statusCode).toBe(201);
    expect(sync.connect).toHaveBeenCalledWith('public-sandbox-abc123', 'Invented Bank', null);
    expect(sync.linkToken).toHaveBeenCalledWith(null);
    expect((await a.inject({ method: 'POST', url: '/api/budget/banks', headers: auth, payload: {} })).statusCode).toBe(400);
  });

  it('answers 400 when Plaid is not set up, and never leaks an access token', async () => {
    const { a } = await app({ connect: vi.fn(async () => { throw new PlaidError('Plaid is not set up', 'NOT_CONFIGURED', 400); }) });
    const res = await a.inject({ method: 'POST', url: '/api/budget/banks', headers: auth, payload: { publicToken: 'public-sandbox-abc123' } });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: 'NOT_CONFIGURED' });
    expect(JSON.stringify(res.json())).not.toMatch(/access/i);
  });

  it('passes on which accounts were left out, and answers 409 when that was all of them', async () => {
    const payload = { publicToken: 'public-sandbox-abc123', institution: 'Invented Bank' };
    const some = await app({ connect: vi.fn(async () => ({ link: {}, notice: 'One account is already connected.' })) });
    expect((await some.a.inject({ method: 'POST', url: '/api/budget/banks', headers: auth, payload })).json()).toMatchObject({ ok: true, notice: 'One account is already connected.' });
    const all = await app({ connect: vi.fn(async () => { throw new DuplicateAccountsError('Nothing was added.'); }) });
    const res = await all.a.inject({ method: 'POST', url: '/api/budget/banks', headers: auth, payload });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: 'Nothing was added.', code: 'DUPLICATE_ACCOUNTS' });
  });

  it('returns a token to log in to an existing link again', async () => {
    const { a, sync } = await app();
    const res = await a.inject({ method: 'POST', url: `/api/budget/banks/${ID}/link-token`, headers: auth });
    expect(res.json()).toEqual({ linkToken: 'link-sandbox-update' });
    expect(res.headers['cache-control']).toBe('no-store');
    expect(sync.reconnectToken).toHaveBeenCalledWith(ID);
    expect((await a.inject({ method: 'POST', url: '/api/budget/banks/nope/link-token', headers: auth })).statusCode).toBe(400);
  });

  it('passes the chosen saved number to Plaid and to the connection, and refuses one that is not an id', async () => {
    const { a, sync } = await app();
    const post = (url: string, payload: object) => a.inject({ method: 'POST', url, headers: auth, payload });
    await post('/api/budget/banks/link-token', { phoneId: ID });
    expect(sync.linkToken).toHaveBeenCalledWith(ID);
    await post('/api/budget/banks', { publicToken: 'public-sandbox-abc123', institution: 'Invented Bank', phoneId: ID });
    expect(sync.connect).toHaveBeenCalledWith('public-sandbox-abc123', 'Invented Bank', ID);
    sync.linkToken.mockClear(); sync.connect.mockClear();
    for (const phoneId of ['+14165550123', 7, '']) {
      expect((await post('/api/budget/banks/link-token', { phoneId })).statusCode).toBe(400);
      expect((await post('/api/budget/banks', { publicToken: 'public-sandbox-abc123', phoneId })).statusCode).toBe(400);
    }
    expect(sync.linkToken).not.toHaveBeenCalled();
    expect(sync.connect).not.toHaveBeenCalled();
  });

  it('lists, saves and deletes numbers, passing on why one was refused', async () => {
    const { a, phones } = await app();
    const listed = await a.inject({ method: 'GET', url: '/api/budget/banks/phones', headers: auth });
    expect(listed.json()).toEqual({ phones: [{ id: ID, name: 'Sam', lastFour: '0123' }] });
    expect(listed.headers['cache-control']).toBe('no-store');
    expect((await a.inject({ method: 'POST', url: '/api/budget/banks/phones', headers: auth, payload: { name: 'Sam', number: '416-555-0123' } })).statusCode).toBe(200);
    expect(phones.save).toHaveBeenCalledWith('Sam', '416-555-0123');
    expect((await a.inject({ method: 'POST', url: '/api/budget/banks/phones', headers: auth, payload: { name: 'Sam' } })).statusCode).toBe(400);
    expect((await a.inject({ method: 'DELETE', url: `/api/budget/banks/phones/${ID}`, headers: auth })).statusCode).toBe(200);
    expect((await a.inject({ method: 'DELETE', url: '/api/budget/banks/phones/nope', headers: auth })).statusCode).toBe(400);

    const bad = await app();
    bad.phones.save.mockRejectedValue(new BudgetError('Enter a 10-digit Canadian or US phone number'));
    const res = await bad.a.inject({ method: 'POST', url: '/api/budget/banks/phones', headers: auth, payload: { name: 'Sam', number: '1' } });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'Enter a 10-digit Canadian or US phone number' });
  });

  it('syncs one link, disconnects one, and rejects a bad id', async () => {
    const { a, sync } = await app();
    expect((await a.inject({ method: 'POST', url: `/api/budget/banks/${ID}/sync`, headers: auth })).json()).toEqual({ ok: true, added: 3 });
    expect((await a.inject({ method: 'DELETE', url: `/api/budget/banks/${ID}`, headers: auth })).statusCode).toBe(200);
    expect(sync.remove).toHaveBeenCalledWith(ID);
    expect((await a.inject({ method: 'DELETE', url: '/api/budget/banks/nope', headers: auth })).statusCode).toBe(400);
  });

  describe('link-exit (ADR-100)', () => {
    const FAILED = {
      flow: 'connect', errorType: 'ITEM_ERROR', errorCode: 'INVALID_CREDENTIALS', displayMessage: 'The credentials were not correct.',
      status: 'requires_credentials', institutionId: 'ins_9', institutionName: 'Invented Bank', linkSessionId: 'sess-1', requestId: 'req-1',
    };
    const post = (a: Awaited<ReturnType<typeof app>>['a'], payload: unknown) =>
      a.inject({ method: 'POST', url: '/api/budget/banks/link-exit', headers: auth, payload: payload as Record<string, unknown> });

    it('records a failed sign-in in the audit log as a system event, with Plaid\'s reason', async () => {
      const bus = { publish: vi.fn(async () => undefined) };
      const { a } = await app({}, bus);
      const res = await post(a, FAILED);
      expect([res.statusCode, res.json()]).toEqual([200, { ok: true, audited: true }]);
      expect(bus.publish).toHaveBeenCalledWith('system', expect.objectContaining({
        type: 'budget.bank_link_exit', sourceLayer: 'system',
        payload: { ...FAILED, initiatedBy: 'principal', channel: 'console', linkId: null, outcome: 'failure' },
      }));
      expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ errorCode: 'INVALID_CREDENTIALS', institutionName: 'Invented Bank' }), 'budget: Plaid sign-in failed');
    });

    it('records a window closed without an error as cancelled, and keeps only what has Plaid\'s shape', async () => {
      const bus = { publish: vi.fn(async () => undefined) };
      const { a } = await app({}, bus);
      await post(a, { flow: 'reconnect', linkId: ID, errorCode: 'not a code', status: 'Requires Code!', institutionId: 'x'.repeat(200),
        institutionName: 'Bank\nwith password=hunter2', linkSessionId: 'sess-2', password: 'should never be read' });
      const payload = (bus.publish.mock.calls[0] as unknown as [string, { payload: Record<string, unknown> }])[1].payload;
      expect(payload).toMatchObject({ flow: 'reconnect', linkId: ID, outcome: 'cancelled', errorCode: null, status: null, institutionId: null, linkSessionId: 'sess-2' });
      expect(JSON.stringify(payload)).not.toContain('hunter2');
      expect(payload).not.toHaveProperty('password');
    });

    it('refuses a report with no flow, or a reconnect without its connection', async () => {
      const bus = { publish: vi.fn(async () => undefined) };
      const { a } = await app({}, bus);
      expect((await post(a, { ...FAILED, flow: 'other' })).statusCode).toBe(400);
      expect((await post(a, { ...FAILED, flow: 'reconnect' })).statusCode).toBe(400);
      expect(bus.publish).not.toHaveBeenCalled();
    });

    it('still logs without a bus, and answers 500 when the audit log refuses', async () => {
      expect((await post((await app()).a, FAILED)).json()).toEqual({ ok: true, audited: false });
      const failing = await app({}, { publish: vi.fn(async () => { throw new Error('db down'); }) });
      expect((await post(failing.a, FAILED)).statusCode).toBe(500);
    });
  });
});
