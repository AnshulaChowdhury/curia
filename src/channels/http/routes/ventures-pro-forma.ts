// ventures-pro-forma.ts — a business's pro forma (ADR-099). The owner's console only; no agent or tool can reach these.
//
//   GET    /api/ventures/nodes/:id/pro-forma                    — {current, draft, history}, each with its statements
//   PUT    /api/ventures/nodes/:id/pro-forma/draft              — {assumptions, targets?, expectedRevision}: save the draft
//   DELETE /api/ventures/nodes/:id/pro-forma/draft              — throw the draft away
//   POST   /api/ventures/nodes/:id/pro-forma/adopt              — {expectedRevision}: the draft becomes the current version
//   GET    /api/ventures/nodes/:id/pro-forma/workbook?version=  — an .xlsx workbook, always as a download
//   POST   /api/ventures/nodes/:id/pro-forma/save-to-files      — {version?}: keep the workbook with the business's files

import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Logger } from '../../../logger.js';
import type { ProFormaStore } from '../../../ventures/pro-forma/pro-forma-store.js';
import { VentureError } from '../../../ventures/venture-error.js';
import { attachmentDisposition } from '../documents-view.js';
import { assertSecret, type SessionStore } from '../session-auth.js';

export interface ProFormaRouteOptions {
  logger: Logger;
  proForma: Pick<ProFormaStore, 'get' | 'saveDraft' | 'discardDraft' | 'adopt' | 'workbook' | 'saveToFiles'>;
  webAppBootstrapSecret: string | undefined;
  sessions: SessionStore;
}

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export async function ventureProFormaRoutes(app: FastifyInstance, options: ProFormaRouteOptions): Promise<void> {
  const { logger, proForma, webAppBootstrapSecret, sessions } = options;
  const RATE = { bodyLimit: 8 * 1024, config: { rateLimit: { max: 120, timeWindow: '1 minute' } } };
  // Assumptions with thirty lines in each list stay well under this.
  const BIG = { bodyLimit: 256 * 1024, config: { rateLimit: { max: 120, timeWindow: '1 minute' } } };
  const owner = (request: Parameters<typeof assertSecret>[0], reply: FastifyReply): boolean => assertSecret(request, reply, webAppBootstrapSecret, sessions);
  const early = { onRequest: async (request: Parameters<typeof assertSecret>[0], reply: FastifyReply) => (owner(request, reply) ? undefined : reply) };
  const noStore = (reply: FastifyReply) => reply.header('Cache-Control', 'no-store');
  const fail = (reply: FastifyReply, err: unknown) => {
    if (err instanceof VentureError) return reply.status(err.kind === 'not_found' ? 404 : err.kind === 'conflict' ? 409 : 400).send({ error: err.message });
    logger.error({ err }, 'ventures pro forma: call failed');
    return reply.status(500).send({ error: 'Internal error' });
  };
  const versionOf = (v: unknown): number | undefined => {
    if (v === undefined || v === null || v === '') return undefined;
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1) throw new VentureError('version must be a whole number from 1 up');
    return n;
  };
  const base = '/api/ventures/nodes/:id/pro-forma';

  app.get<{ Params: { id: string } }>(base, { ...RATE, ...early }, async (request, reply) => {
    try {
      return noStore(reply).send(await proForma.get(request.params.id));
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.put<{ Params: { id: string }; Body: { assumptions?: unknown; targets?: unknown; expectedRevision?: unknown } | undefined }>(`${base}/draft`, { ...BIG, ...early }, async (request, reply) => {
    try {
      const draft = await proForma.saveDraft(request.params.id, request.body?.assumptions, request.body?.targets, request.body?.expectedRevision);
      return noStore(reply).send({ draft });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.delete<{ Params: { id: string } }>(`${base}/draft`, { ...RATE, ...early }, async (request, reply) => {
    try {
      await proForma.discardDraft(request.params.id);
      return noStore(reply).send({ ok: true });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<{ Params: { id: string }; Body: { expectedRevision?: unknown } | undefined }>(`${base}/adopt`, { ...RATE, ...early }, async (request, reply) => {
    try {
      const adopted = await proForma.adopt(request.params.id, request.body?.expectedRevision);
      logger.info({ nodeId: request.params.id, version: adopted.version }, 'pro forma adopted by the owner');
      return noStore(reply).send({ current: adopted });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.get<{ Params: { id: string }; Querystring: { version?: string } }>(`${base}/workbook`, { ...RATE, ...early }, async (request, reply) => {
    try {
      const { filename, bytes } = await proForma.workbook(request.params.id, versionOf(request.query.version));
      return noStore(reply)
        .header('Content-Type', XLSX)
        .header('Content-Disposition', attachmentDisposition(filename))
        .header('X-Content-Type-Options', 'nosniff')
        .header('Content-Security-Policy', "sandbox; default-src 'none'")
        .send(bytes);
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<{ Params: { id: string }; Body: { version?: unknown } | undefined }>(`${base}/save-to-files`, { ...RATE, ...early }, async (request, reply) => {
    try {
      const saved = await proForma.saveToFiles(request.params.id, versionOf(request.body?.version));
      logger.info({ nodeId: request.params.id, fileId: saved.fileId, alreadyThere: saved.alreadyThere }, 'pro forma workbook kept with the business');
      return noStore(reply).send(saved);
    } catch (err) {
      return fail(reply, err);
    }
  });
}
