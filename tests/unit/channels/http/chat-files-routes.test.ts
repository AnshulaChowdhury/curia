// /api/chat/files: owner only, checked before a large body is read; the file is the raw body; the store's refusals come
// back as the right status with its words.
import { describe, it, expect, vi } from 'vitest';
import Fastify from 'fastify';
import { chatFileRoutes } from '../../../../src/channels/http/routes/chat-files.js';
import { ChatFileError, MAX_FILE_BYTES } from '../../../../src/chat-files/file-format.js';
import type { Logger } from '../../../../src/logger.js';
import type { SessionStore } from '../../../../src/channels/http/session-auth.js';

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as unknown as Logger;
const SECRET = 'a-long-bootstrap-secret-for-tests-0123456789';
const auth = { 'x-web-bootstrap-secret': SECRET };
const ID = '11111111-1111-4111-8111-111111111111';
const FILE = { id: ID, filename: 'plan.pdf', format: 'pdf', size: 3, ready: true };

async function app(over: Record<string, unknown> = {}) {
  const files = {
    add: vi.fn(async () => ({ file: FILE, duplicate: false })), list: vi.fn(async () => [FILE]),
    setText: vi.fn(async () => FILE), linkSheet: vi.fn(async () => FILE), detach: vi.fn(async () => undefined), ...over,
  };
  const a = Fastify();
  await a.register(chatFileRoutes, { logger, files: files as never, webAppBootstrapSecret: SECRET, sessions: new Map() as SessionStore });
  return { a, files };
}

describe('/api/chat/files', () => {
  it('refuses every route without the owner, before touching the store', async () => {
    const { a, files } = await app();
    const calls = [
      ['POST', '/api/chat/files?conversationId=c1&name=plan.pdf', 'application/octet-stream', Buffer.from('%PDF-')],
      ['GET', '/api/chat/files?conversationId=c1', undefined, undefined],
      ['PUT', `/api/chat/files/${ID}/text`, 'application/json', '{not json'],
      ['PUT', `/api/chat/files/${ID}/sheet`, 'application/json', '{}'],
      ['DELETE', `/api/chat/files/${ID}?conversationId=c1`, undefined, undefined],
    ] as const;
    for (const [method, url, type, payload] of calls) {
      const res = await a.inject({ method, url, ...(type ? { headers: { 'content-type': type } } : {}), ...(payload !== undefined ? { payload } : {}) });
      expect(res.statusCode, `${method} ${url}`).toBe(401);
    }
    for (const fn of Object.values(files)) expect(fn).not.toHaveBeenCalled();
  });

  it('takes the file as the raw body and passes the chat and the name to the store', async () => {
    const { a, files } = await app();
    const body = Buffer.from('%PDF-1.7 ...');
    const res = await a.inject({ method: 'POST', url: '/api/chat/files?conversationId=c1&name=plan.pdf', headers: { ...auth, 'content-type': 'application/octet-stream' }, payload: body });
    expect(res.statusCode).toBe(201);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(files.add).toHaveBeenCalledWith('c1', 'plan.pdf', body);
    const again = await app({ add: vi.fn(async () => ({ file: FILE, duplicate: true })) });
    expect((await again.a.inject({ method: 'POST', url: '/api/chat/files?conversationId=c1&name=plan.pdf', headers: { ...auth, 'content-type': 'application/octet-stream' }, payload: body })).statusCode).toBe(200);
  });

  it('refuses a body that is not the file, and one over 10 MB', async () => {
    const { a, files } = await app();
    const json = await a.inject({ method: 'POST', url: '/api/chat/files?conversationId=c1&name=plan.pdf', headers: auth, payload: { not: 'a file' } });
    expect(json.statusCode).toBe(400);
    const big = await a.inject({ method: 'POST', url: '/api/chat/files?conversationId=c1&name=plan.pdf', headers: { ...auth, 'content-type': 'application/octet-stream' }, payload: Buffer.alloc(MAX_FILE_BYTES + 2048) });
    expect(big.statusCode).toBe(413);
    expect(files.add).not.toHaveBeenCalled();
  });

  it('answers the store\'s refusals with their words and the right status', async () => {
    for (const [kind, status] of [['invalid', 400], ['conflict', 409], ['not_found', 404], ['too_large', 413]] as const) {
      const { a } = await app({ add: vi.fn(async () => { throw new ChatFileError(`said ${kind}`, kind); }) });
      const res = await a.inject({ method: 'POST', url: '/api/chat/files?conversationId=c1&name=plan.pdf', headers: { ...auth, 'content-type': 'application/octet-stream' }, payload: Buffer.from('x') });
      expect(res.statusCode).toBe(status);
      expect(res.json()).toEqual({ error: `said ${kind}` });
    }
    const { a } = await app({ list: vi.fn(async () => { throw new Error('db down'); }) });
    const res = await a.inject({ method: 'GET', url: '/api/chat/files?conversationId=c1', headers: auth });
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ error: 'Internal error' });
  });

  it('sends a Word document\'s text, ties a sheet, lists and detaches', async () => {
    const { a, files } = await app();
    expect((await a.inject({ method: 'PUT', url: `/api/chat/files/${ID}/text`, headers: auth, payload: { conversationId: 'c1', text: '# Plan', pages: 2 } })).statusCode).toBe(200);
    expect(files.setText).toHaveBeenCalledWith(ID, 'c1', '# Plan', 2);
    expect((await a.inject({ method: 'PUT', url: `/api/chat/files/${ID}/sheet`, headers: auth, payload: { conversationId: 'c1', sheetId: ID } })).statusCode).toBe(200);
    expect(files.linkSheet).toHaveBeenCalledWith(ID, 'c1', ID);
    expect((await a.inject({ method: 'GET', url: '/api/chat/files?conversationId=c1', headers: auth })).json()).toEqual({ files: [FILE] });
    expect((await a.inject({ method: 'DELETE', url: `/api/chat/files/${ID}?conversationId=c1`, headers: auth })).statusCode).toBe(200);
    expect(files.detach).toHaveBeenCalledWith(ID, 'c1');
  });
});
