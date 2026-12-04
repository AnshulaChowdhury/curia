// /api/ventures/*/files: owner only, checked before a large body is read; a download is always a download.
import { describe, it, expect, vi } from 'vitest';
import Fastify from 'fastify';
import { ventureFileRoutes } from '../../../../src/channels/http/routes/ventures-files.js';
import { VentureError } from '../../../../src/ventures/venture-error.js';
import type { Logger } from '../../../../src/logger.js';
import type { SessionStore } from '../../../../src/channels/http/session-auth.js';

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as unknown as Logger;
const SECRET = 'a-long-bootstrap-secret-for-tests-0123456789';
const auth = { 'x-web-bootstrap-secret': SECRET };
const ID = '11111111-1111-4111-8111-111111111111';
const FILE = { id: ID, nodeId: ID, filename: 'plan.pdf', format: 'pdf', kind: 'business_plan', size: 9 };

async function app(over: Record<string, unknown> = {}) {
  const files = {
    list: vi.fn(async () => [FILE]), upload: vi.fn(async () => FILE),
    download: vi.fn(async () => ({ filename: 'Moonray plan “2027”.pdf', format: 'pdf', bytes: Buffer.from('%PDF-1.7') })),
    update: vi.fn(async () => FILE), archive: vi.fn(async () => FILE), restore: vi.fn(async () => FILE), ...over,
  };
  const a = Fastify();
  await a.register(ventureFileRoutes, { logger, files: files as never, webAppBootstrapSecret: SECRET, sessions: new Map() as SessionStore });
  return { a, files };
}

describe('/api/ventures files', () => {
  it('refuses every route without the owner, before touching the store', async () => {
    const { a, files } = await app();
    for (const [method, url] of [['GET', `/api/ventures/nodes/${ID}/files`], ['POST', `/api/ventures/nodes/${ID}/files?name=a.pdf`], ['GET', `/api/ventures/files/${ID}/download`],
      ['PATCH', `/api/ventures/files/${ID}`], ['POST', `/api/ventures/files/${ID}/archive`], ['POST', `/api/ventures/files/${ID}/restore`]] as const) {
      expect((await a.inject({ method, url, headers: { 'content-type': 'application/octet-stream' }, payload: Buffer.from('x') })).statusCode, `${method} ${url}`).toBe(401);
    }
    for (const fn of Object.values(files)) expect(fn).not.toHaveBeenCalled();
  });

  it('serves a download as an attachment that cannot run in the console', async () => {
    const { a } = await app();
    const res = await a.inject({ method: 'GET', url: `/api/ventures/files/${ID}/download`, headers: auth });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.headers['content-disposition']).toMatch(/^attachment; filename="Moonray plan _2027_\.pdf"; filename\*=UTF-8''/);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['content-security-policy']).toContain('sandbox');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toBe('%PDF-1.7');
  });

  it('takes an upload as the raw body with its name and kind, and refuses one over 10 MB', async () => {
    const { a, files } = await app();
    const body = Buffer.from('%PDF-1.7');
    const res = await a.inject({ method: 'POST', url: `/api/ventures/nodes/${ID}/files?name=plan.pdf&kind=business_plan`, headers: { ...auth, 'content-type': 'application/octet-stream' }, payload: body });
    expect(res.statusCode).toBe(201);
    expect(files.upload).toHaveBeenCalledWith(ID, 'plan.pdf', 'business_plan', body);
    const big = await a.inject({ method: 'POST', url: `/api/ventures/nodes/${ID}/files?name=plan.pdf`, headers: { ...auth, 'content-type': 'application/octet-stream' }, payload: Buffer.alloc(10 * 1024 * 1024 + 2048) });
    expect(big.statusCode).toBe(413);
  });

  it('lists archived files only when asked, and answers a refusal with its words', async () => {
    const { a, files } = await app();
    await a.inject({ method: 'GET', url: `/api/ventures/nodes/${ID}/files?archived=1`, headers: auth });
    expect(files.list).toHaveBeenCalledWith(ID, true);
    const dup = await app({ upload: vi.fn(async () => { throw new VentureError('This business already keeps that file', 'conflict'); }) });
    const res = await dup.a.inject({ method: 'POST', url: `/api/ventures/nodes/${ID}/files?name=plan.pdf`, headers: { ...auth, 'content-type': 'application/octet-stream' }, payload: Buffer.from('x') });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: 'This business already keeps that file' });
  });
});
