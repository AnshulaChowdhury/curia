// ventures-files.ts — a business's own files, on its Files tab (ADR-097). The owner's console only; no agent or tool can
// reach these routes.
//
//   GET   /api/ventures/nodes/:id/files?archived=1  — the files (never their bytes), archived ones too when asked
//   POST  /api/ventures/nodes/:id/files?name=&kind=  — the file as the raw body (application/octet-stream), 10 MB at most
//   GET   /api/ventures/files/:fileId/download        — the original bytes, always as a download
//   PATCH /api/ventures/files/:fileId                 — {filename?, kind?}
//   POST  /api/ventures/files/:fileId/archive|restore
//
// A download is never rendered by the browser: it is sent as an attachment with a fixed type, no sniffing and a
// sandboxing policy, so an uploaded PDF or a document carrying script cannot run in the console.

import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Logger } from '../../../logger.js';
import type { VentureFileStore } from '../../../ventures/file-store.js';
import { VentureError } from '../../../ventures/venture-error.js';
import { MAX_FILE_BYTES, type FileFormat } from '../../../chat-files/file-format.js';
import { attachmentDisposition } from '../documents-view.js';
import { assertSecret, type SessionStore } from '../session-auth.js';

export interface VentureFileRouteOptions {
  logger: Logger;
  files: Pick<VentureFileStore, 'list' | 'upload' | 'download' | 'update' | 'archive' | 'restore'>;
  webAppBootstrapSecret: string | undefined;
  sessions: SessionStore;
}

const TYPES: Record<FileFormat, string> = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pdf: 'application/pdf',
  md: 'text/markdown; charset=utf-8',
  csv: 'text/csv; charset=utf-8',
};

export async function ventureFileRoutes(app: FastifyInstance, options: VentureFileRouteOptions): Promise<void> {
  const { logger, files, webAppBootstrapSecret, sessions } = options;
  const RATE = { bodyLimit: 8 * 1024, config: { rateLimit: { max: 120, timeWindow: '1 minute' } } };
  const owner = (request: Parameters<typeof assertSecret>[0], reply: FastifyReply): boolean => assertSecret(request, reply, webAppBootstrapSecret, sessions);
  // The owner is checked before a body of up to 10 MB is read.
  const early = { onRequest: async (request: Parameters<typeof assertSecret>[0], reply: FastifyReply) => (owner(request, reply) ? undefined : reply) };
  const noStore = (reply: FastifyReply) => reply.header('Cache-Control', 'no-store');
  const fail = (reply: FastifyReply, err: unknown) => {
    if (err instanceof VentureError) {
      return reply.status(err.kind === 'not_found' ? 404 : err.kind === 'conflict' ? 409 : 400).send({ error: err.message });
    }
    logger.error({ err }, 'ventures files: call failed');
    return reply.status(500).send({ error: 'Internal error' });
  };

  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: MAX_FILE_BYTES + 1024 },
    (_request, body, done) => done(null, body));

  app.get<{ Params: { id: string }; Querystring: { archived?: string } }>('/api/ventures/nodes/:id/files', { ...RATE, ...early }, async (request, reply) => {
    try {
      return noStore(reply).send({ files: await files.list(request.params.id, request.query.archived === '1') });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<{ Params: { id: string }; Querystring: { name?: string; kind?: string }; Body: Buffer }>(
    '/api/ventures/nodes/:id/files', { ...RATE, bodyLimit: MAX_FILE_BYTES + 1024, ...early }, async (request, reply) => {
      if (!Buffer.isBuffer(request.body)) return reply.status(400).send({ error: 'Send the file as the request body (application/octet-stream)' });
      try {
        const made = await files.upload(request.params.id, request.query.name, request.query.kind, request.body);
        logger.info({ nodeId: made.nodeId, fileId: made.id, format: made.format, size: made.size }, 'ventures: file uploaded to a business');
        return noStore(reply).status(201).send({ file: made });
      } catch (err) {
        return fail(reply, err);
      }
    });

  app.get<{ Params: { fileId: string } }>('/api/ventures/files/:fileId/download', { ...RATE, ...early }, async (request, reply) => {
    try {
      const got = await files.download(request.params.fileId);
      return noStore(reply)
        .header('Content-Type', TYPES[got.format])
        .header('Content-Disposition', attachmentDisposition(got.filename))
        .header('X-Content-Type-Options', 'nosniff')
        .header('Content-Security-Policy', "sandbox; default-src 'none'")
        .send(got.bytes);
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.patch<{ Params: { fileId: string }; Body: { filename?: unknown; kind?: unknown } | undefined }>('/api/ventures/files/:fileId', { ...RATE, ...early }, async (request, reply) => {
    try {
      return noStore(reply).send({ file: await files.update(request.params.fileId, request.body ?? {}) });
    } catch (err) {
      return fail(reply, err);
    }
  });

  for (const action of ['archive', 'restore'] as const) {
    app.post<{ Params: { fileId: string } }>(`/api/ventures/files/:fileId/${action}`, { ...RATE, ...early }, async (request, reply) => {
      try {
        const done = await files[action](request.params.fileId);
        logger.info({ nodeId: done.nodeId, fileId: done.id }, `ventures: file ${action === 'archive' ? 'archived' : 'restored'}`);
        return noStore(reply).send({ file: done });
      } catch (err) {
        return fail(reply, err);
      }
    });
  }
}
