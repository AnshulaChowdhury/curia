// ventures.ts — the Projects page's businesses and their visions (ADR-085). The owner's console only.
//
//   GET    /api/ventures/nodes[?includeArchived=1]          — every business, flat, with its parent id
//   POST   /api/ventures/nodes                              — {name, parentId?, kind?, timezone?, fiscalYearStartMonth?}
//   PATCH  /api/ventures/nodes/:id                          — any of name, kind, timezone, fiscalYearStartMonth, position, parentId
//   POST   /api/ventures/nodes/:id/archive | /restore       — put a business away, or bring it back
//   GET    /api/ventures/nodes/:id/vision                   — {current, draft, history}
//   GET    /api/ventures/nodes/:id/vision/versions/:version — one version, with its words
//   PUT    /api/ventures/nodes/:id/vision/draft             — {content, expectedRevision}: save the draft
//   DELETE /api/ventures/nodes/:id/vision/draft             — throw the draft away
//   POST   /api/ventures/nodes/:id/vision/adopt             — {expectedRevision}: the draft becomes the current version
//
// Every route needs the signed-in owner (session cookie or the bootstrap secret). Nothing here is reachable by an agent.

import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Logger } from '../../../logger.js';
import type { NodeStore } from '../../../ventures/node-store.js';
import type { VisionStore } from '../../../ventures/vision-store.js';
import { VentureError } from '../../../ventures/venture-error.js';
import { assertSecret, type SessionStore } from '../session-auth.js';
import { isUuid } from '../../../util/uuid.js';

export interface VentureRouteOptions {
  logger: Logger;
  nodes: Pick<NodeStore, 'list' | 'get' | 'create' | 'update' | 'archive' | 'restore'>;
  vision: Pick<VisionStore, 'get' | 'getVersion' | 'saveDraft' | 'discardDraft' | 'adopt'>;
  webAppBootstrapSecret: string | undefined;
  sessions: SessionStore;
}

export async function ventureRoutes(app: FastifyInstance, options: VentureRouteOptions): Promise<void> {
  const { logger, nodes, vision, webAppBootstrapSecret, sessions } = options;
  const RATE = { bodyLimit: 8 * 1024, config: { rateLimit: { max: 120, timeWindow: '1 minute' } } };
  // A vision is up to 16,000 characters, which can be four bytes each once written out as JSON.
  const BIG = { bodyLimit: 128 * 1024, config: { rateLimit: { max: 60, timeWindow: '1 minute' } } };
  const owner = (request: Parameters<typeof assertSecret>[0], reply: FastifyReply): boolean => assertSecret(request, reply, webAppBootstrapSecret, sessions);
  const noStore = (reply: FastifyReply) => reply.header('Cache-Control', 'no-store');
  const fail = (reply: FastifyReply, err: unknown) => {
    if (err instanceof VentureError) {
      return reply.status(err.kind === 'not_found' ? 404 : err.kind === 'conflict' ? 409 : 400).send({ error: err.message });
    }
    logger.error({ err }, 'ventures: call failed');
    return reply.status(500).send({ error: 'Internal error' });
  };
  const needId = (reply: FastifyReply, id: string): boolean => {
    if (isUuid(id)) return true;
    reply.status(400).send({ error: 'A business id is required' });
    return false;
  };

  app.get<{ Querystring: { includeArchived?: string } }>('/api/ventures/nodes', RATE, async (request, reply) => {
    if (!owner(request, reply)) return reply;
    try {
      return noStore(reply).send({ nodes: await nodes.list(request.query.includeArchived === '1') });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<{ Body: Record<string, unknown> | undefined }>('/api/ventures/nodes', RATE, async (request, reply) => {
    if (!owner(request, reply)) return reply;
    const { parentId, name, kind, timezone, fiscalYearStartMonth } = request.body ?? {};
    try {
      return noStore(reply).status(201).send({ node: await nodes.create({ parentId, name, kind, timezone, fiscalYearStartMonth }) });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.patch<{ Params: { id: string }; Body: Record<string, unknown> | undefined }>('/api/ventures/nodes/:id', RATE, async (request, reply) => {
    if (!owner(request, reply)) return reply;
    if (!needId(reply, request.params.id)) return reply;
    const { parentId, name, kind, timezone, fiscalYearStartMonth, position } = request.body ?? {};
    // Only the fields sent are changed; an absent one stays absent here so the store can tell it from null.
    const patch = Object.fromEntries(Object.entries({ parentId, name, kind, timezone, fiscalYearStartMonth, position }).filter(([, v]) => v !== undefined));
    try {
      return noStore(reply).send({ node: await nodes.update(request.params.id, patch) });
    } catch (err) {
      return fail(reply, err);
    }
  });

  for (const action of ['archive', 'restore'] as const) {
    app.post<{ Params: { id: string } }>(`/api/ventures/nodes/:id/${action}`, RATE, async (request, reply) => {
      if (!owner(request, reply)) return reply;
      if (!needId(reply, request.params.id)) return reply;
      try {
        return noStore(reply).send({ node: await nodes[action](request.params.id) });
      } catch (err) {
        return fail(reply, err);
      }
    });
  }

  app.get<{ Params: { id: string } }>('/api/ventures/nodes/:id/vision', RATE, async (request, reply) => {
    if (!owner(request, reply)) return reply;
    if (!needId(reply, request.params.id)) return reply;
    try {
      return noStore(reply).send(await vision.get(request.params.id));
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.get<{ Params: { id: string; version: string } }>('/api/ventures/nodes/:id/vision/versions/:version', RATE, async (request, reply) => {
    if (!owner(request, reply)) return reply;
    if (!needId(reply, request.params.id)) return reply;
    const number = /^\d{1,6}$/.test(request.params.version) ? Number(request.params.version) : 0;
    try {
      return noStore(reply).send({ version: await vision.getVersion(request.params.id, number) });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.put<{ Params: { id: string }; Body: { content?: unknown; expectedRevision?: unknown } | undefined }>('/api/ventures/nodes/:id/vision/draft', BIG, async (request, reply) => {
    if (!owner(request, reply)) return reply;
    if (!needId(reply, request.params.id)) return reply;
    try {
      const draft = await vision.saveDraft(request.params.id, request.body?.content, request.body?.expectedRevision);
      return noStore(reply).send({ draft });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.delete<{ Params: { id: string } }>('/api/ventures/nodes/:id/vision/draft', RATE, async (request, reply) => {
    if (!owner(request, reply)) return reply;
    if (!needId(reply, request.params.id)) return reply;
    try {
      await vision.discardDraft(request.params.id);
      return noStore(reply).send({ ok: true });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<{ Params: { id: string }; Body: { expectedRevision?: unknown } | undefined }>('/api/ventures/nodes/:id/vision/adopt', RATE, async (request, reply) => {
    if (!owner(request, reply)) return reply;
    if (!needId(reply, request.params.id)) return reply;
    try {
      const adopted = await vision.adopt(request.params.id, request.body?.expectedRevision);
      logger.info({ nodeId: request.params.id, version: adopted.version }, 'vision adopted by the owner');
      return noStore(reply).send({ current: adopted });
    } catch (err) {
      return fail(reply, err);
    }
  });
}
