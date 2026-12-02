// ventures-meetings.ts — a business's weekly meeting (ADR-090). The owner's console only.
//
//   GET    /api/ventures/nodes/:id/meetings           — {open, recent}: the meetings in progress, and the last closed ones
//   POST   /api/ventures/nodes/:id/meetings           — {kind?: 'weekly' | 'quarterly' | 'annual', reviewQuarter?}: start one
//   GET    /api/ventures/meetings/:mid                — one meeting, with its snapshot when closed
//   PATCH  /api/ventures/meetings/:mid                — {notes?: {checkin?, ...}, health?: {vision?: 1 to 5, ...}}: keep notes and ratings for an open meeting
//   POST   /api/ventures/meetings/:mid/close          — {rating: 1 to 10}: close it, recording where the plan stood
//   DELETE /api/ventures/meetings/:mid                — throw away an open meeting started by mistake
//
// Every route needs the signed-in owner. Nothing here is reachable by an agent.

import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Logger } from '../../../logger.js';
import type { MeetingStore } from '../../../ventures/meeting-store.js';
import { VentureError } from '../../../ventures/venture-error.js';
import { assertSecret, type SessionStore } from '../session-auth.js';
import { isUuid } from '../../../util/uuid.js';

export interface VentureMeetingRouteOptions {
  logger: Logger;
  meetings: Pick<MeetingStore, 'list' | 'get' | 'start' | 'saveNotes' | 'close' | 'discard'>;
  webAppBootstrapSecret: string | undefined;
  sessions: SessionStore;
}

type Body = Record<string, unknown> | undefined;

export async function ventureMeetingRoutes(app: FastifyInstance, options: VentureMeetingRouteOptions): Promise<void> {
  const { logger, meetings, webAppBootstrapSecret, sessions } = options;
  const RATE = { bodyLimit: 32 * 1024, config: { rateLimit: { max: 120, timeWindow: '1 minute' } } };
  const owner = (request: Parameters<typeof assertSecret>[0], reply: FastifyReply): boolean => assertSecret(request, reply, webAppBootstrapSecret, sessions);
  const noStore = (reply: FastifyReply) => reply.header('Cache-Control', 'no-store');
  const fail = (reply: FastifyReply, err: unknown) => {
    if (err instanceof VentureError) {
      return reply.status(err.kind === 'not_found' ? 404 : err.kind === 'conflict' ? 409 : 400).send({ error: err.message });
    }
    logger.error({ err }, 'ventures meetings: call failed');
    return reply.status(500).send({ error: 'Internal error' });
  };
  const needId = (reply: FastifyReply, id: string, what: string): boolean => {
    if (isUuid(id)) return true;
    reply.status(400).send({ error: `A ${what} id is required` });
    return false;
  };

  app.get<{ Params: { id: string } }>('/api/ventures/nodes/:id/meetings', RATE, async (request, reply) => {
    if (!owner(request, reply) || !needId(reply, request.params.id, 'business')) return reply;
    try {
      return noStore(reply).send(await meetings.list(request.params.id));
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<{ Params: { id: string }; Body: Body }>('/api/ventures/nodes/:id/meetings', RATE, async (request, reply) => {
    if (!owner(request, reply) || !needId(reply, request.params.id, 'business')) return reply;
    try {
      return noStore(reply).status(201).send({ meeting: await meetings.start(request.params.id, request.body?.['kind'], request.body?.['reviewQuarter']) });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.get<{ Params: { mid: string } }>('/api/ventures/meetings/:mid', RATE, async (request, reply) => {
    if (!owner(request, reply) || !needId(reply, request.params.mid, 'meeting')) return reply;
    try {
      return noStore(reply).send({ meeting: await meetings.get(request.params.mid) });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.patch<{ Params: { mid: string }; Body: Body }>('/api/ventures/meetings/:mid', RATE, async (request, reply) => {
    if (!owner(request, reply) || !needId(reply, request.params.mid, 'meeting')) return reply;
    try {
      return noStore(reply).send({ meeting: await meetings.saveNotes(request.params.mid, request.body?.['notes'], request.body?.['health']) });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<{ Params: { mid: string }; Body: Body }>('/api/ventures/meetings/:mid/close', RATE, async (request, reply) => {
    if (!owner(request, reply) || !needId(reply, request.params.mid, 'meeting')) return reply;
    try {
      const meeting = await meetings.close(request.params.mid, request.body?.['rating']);
      logger.info({ meetingId: meeting.id, nodeId: meeting.nodeId, rating: meeting.rating }, 'meeting closed by the owner');
      return noStore(reply).send({ meeting });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.delete<{ Params: { mid: string } }>('/api/ventures/meetings/:mid', RATE, async (request, reply) => {
    if (!owner(request, reply) || !needId(reply, request.params.mid, 'meeting')) return reply;
    try {
      await meetings.discard(request.params.mid);
      return noStore(reply).send({ ok: true });
    } catch (err) {
      return fail(reply, err);
    }
  });
}
