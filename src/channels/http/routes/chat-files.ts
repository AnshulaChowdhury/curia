// chat-files.ts — files the owner attaches in the web chat. Owner only; no agent or tool can reach these routes.
//
//   POST   /api/chat/files?conversationId=&name=   — the file as the raw body (application/octet-stream), 10 MB at most
//   GET    /api/chat/files?conversationId=         — the files attached to that chat (never their bytes)
//   PUT    /api/chat/files/:id/text                — {conversationId, text, pages?}: a Word file's text from the converter
//   PUT    /api/chat/files/:id/sheet               — {conversationId, sheetId}: the sheet a spreadsheet's cells went to
//   DELETE /api/chat/files/:id?conversationId=     — take it off the chat
//
// The body is the file itself, so no multipart dependency is needed; the parser is registered on this plugin only.

import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Logger } from '../../../logger.js';
import type { ChatFileStore } from '../../../chat-files/chat-file-store.js';
import { ChatFileError, MAX_FILE_BYTES } from '../../../chat-files/file-format.js';
import { MAX_TEXT_CHARACTERS } from '../../../chat-files/document-text.js';
import { assertSecret, type SessionStore } from '../session-auth.js';

export interface ChatFileRouteOptions {
  logger: Logger;
  files: Pick<ChatFileStore, 'add' | 'list' | 'setText' | 'linkSheet' | 'detach'>;
  webAppBootstrapSecret: string | undefined;
  sessions: SessionStore;
}

export async function chatFileRoutes(app: FastifyInstance, options: ChatFileRouteOptions): Promise<void> {
  const { logger, files, webAppBootstrapSecret, sessions } = options;
  const RATE = { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } };
  const owner = (request: Parameters<typeof assertSecret>[0], reply: FastifyReply): boolean => assertSecret(request, reply, webAppBootstrapSecret, sessions);
  // The owner is checked before a body of up to 10 MB is read.
  const early = { onRequest: async (request: Parameters<typeof assertSecret>[0], reply: FastifyReply) => (owner(request, reply) ? undefined : reply) };
  const noStore = (reply: FastifyReply) => reply.header('Cache-Control', 'no-store');
  const fail = (reply: FastifyReply, err: unknown) => {
    if (err instanceof ChatFileError) {
      const status = err.kind === 'not_found' ? 404 : err.kind === 'conflict' ? 409 : err.kind === 'too_large' ? 413 : 400;
      return reply.status(status).send({ error: err.message });
    }
    logger.error({ err }, 'chat files: call failed');
    return reply.status(500).send({ error: 'Internal error' });
  };

  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: MAX_FILE_BYTES + 1024 },
    (_request, body, done) => done(null, body));

  app.post<{ Querystring: { conversationId?: string; name?: string }; Body: Buffer }>(
    '/api/chat/files', { bodyLimit: MAX_FILE_BYTES + 1024, ...RATE, ...early }, async (request, reply) => {
      if (!Buffer.isBuffer(request.body)) return reply.status(400).send({ error: 'Send the file as the request body (application/octet-stream)' });
      try {
        const added = await files.add(request.query.conversationId, request.query.name, request.body);
        logger.info({ fileId: added.file.id, format: added.file.format, size: added.file.size, duplicate: added.duplicate }, 'chat files: file attached');
        return noStore(reply).status(added.duplicate ? 200 : 201).send(added);
      } catch (err) {
        return fail(reply, err);
      }
    });

  app.get<{ Querystring: { conversationId?: string } }>('/api/chat/files', { ...RATE, ...early }, async (request, reply) => {
    try {
      return noStore(reply).send({ files: await files.list(request.query.conversationId) });
    } catch (err) {
      return fail(reply, err);
    }
  });

  // A document's text can be four bytes a character once written out as JSON.
  app.put<{ Params: { id: string }; Body: { conversationId?: unknown; text?: unknown; pages?: unknown } | undefined }>(
    '/api/chat/files/:id/text', { bodyLimit: MAX_TEXT_CHARACTERS * 4 + 4096, ...RATE, ...early }, async (request, reply) => {
      try {
        return noStore(reply).send({ file: await files.setText(request.params.id, request.body?.conversationId, request.body?.text, request.body?.pages) });
      } catch (err) {
        return fail(reply, err);
      }
    });

  app.put<{ Params: { id: string }; Body: { conversationId?: unknown; sheetId?: unknown } | undefined }>(
    '/api/chat/files/:id/sheet', { bodyLimit: 4096, ...RATE, ...early }, async (request, reply) => {
      try {
        return noStore(reply).send({ file: await files.linkSheet(request.params.id, request.body?.conversationId, request.body?.sheetId) });
      } catch (err) {
        return fail(reply, err);
      }
    });

  app.delete<{ Params: { id: string }; Querystring: { conversationId?: string } }>('/api/chat/files/:id', { ...RATE, ...early }, async (request, reply) => {
    try {
      await files.detach(request.params.id, request.query.conversationId);
      return noStore(reply).send({ ok: true });
    } catch (err) {
      return fail(reply, err);
    }
  });
}
