// ventures-scorecard.ts — a business's weekly scorecard (ADR-089). The owner's console only.
//
//   GET  /api/ventures/nodes/:id/scorecard[?weeks=13&ending=YYYY-MM-DD] — the measurables, their weeks, and what a roll-up could add up
//   POST /api/ventures/nodes/:id/measurables                            — {name, unit, owner, currency?, direction?, target?, targetHigh?, summable?, timeAgg?, memberIds?}
//   PATCH /api/ventures/measurables/:mid                                — any of those but the members
//   POST /api/ventures/measurables/:mid/archive | /restore              — put one away, or bring it back
//   PUT  /api/ventures/measurables/:mid/values/:week                    — {value: number | null}: type in a week's number, or clear it
//   PUT  /api/ventures/measurables/:mid/members                         — {memberIds}: what a roll-up adds up
//   POST /api/ventures/measurables/:mid/issue                           — {week}: raise an issue about a week that missed its target
//
// Every route needs the signed-in owner. Nothing here is reachable by an agent.

import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Logger } from '../../../logger.js';
import type { ScorecardStore } from '../../../ventures/scorecard-store.js';
import { VentureError } from '../../../ventures/venture-error.js';
import { assertSecret, type SessionStore } from '../session-auth.js';
import { isUuid } from '../../../util/uuid.js';

export interface VentureScorecardRouteOptions {
  logger: Logger;
  scorecard: Pick<ScorecardStore, 'scorecard' | 'createMeasurable' | 'updateMeasurable' | 'archiveMeasurable' | 'restoreMeasurable' | 'setValue' | 'setMembers' | 'raiseIssue'>;
  webAppBootstrapSecret: string | undefined;
  sessions: SessionStore;
}

type Body = Record<string, unknown> | undefined;

export async function ventureScorecardRoutes(app: FastifyInstance, options: VentureScorecardRouteOptions): Promise<void> {
  const { logger, scorecard, webAppBootstrapSecret, sessions } = options;
  const RATE = { bodyLimit: 16 * 1024, config: { rateLimit: { max: 240, timeWindow: '1 minute' } } };
  const owner = (request: Parameters<typeof assertSecret>[0], reply: FastifyReply): boolean => assertSecret(request, reply, webAppBootstrapSecret, sessions);
  const noStore = (reply: FastifyReply) => reply.header('Cache-Control', 'no-store');
  const fail = (reply: FastifyReply, err: unknown) => {
    if (err instanceof VentureError) {
      return reply.status(err.kind === 'not_found' ? 404 : err.kind === 'conflict' ? 409 : 400).send({ error: err.message });
    }
    logger.error({ err }, 'ventures scorecard: call failed');
    return reply.status(500).send({ error: 'Internal error' });
  };
  const needId = (reply: FastifyReply, id: string, what: string): boolean => {
    if (isUuid(id)) return true;
    reply.status(400).send({ error: `A ${what} id is required` });
    return false;
  };
  /** Only the fields named are passed on, and only those sent, so the store can tell an absent field from null. */
  const pick = (body: Body, fields: readonly string[]): Record<string, unknown> =>
    Object.fromEntries(fields.flatMap(f => (body !== undefined && body[f] !== undefined ? [[f, body[f]]] : [])));
  const FIELDS = ['name', 'unit', 'currency', 'direction', 'target', 'targetHigh', 'owner', 'summable', 'timeAgg'] as const; // plus memberIds and source, on creation only

  app.get<{ Params: { id: string }; Querystring: { weeks?: string; ending?: string } }>('/api/ventures/nodes/:id/scorecard', RATE, async (request, reply) => {
    if (!owner(request, reply) || !needId(reply, request.params.id, 'business')) return reply;
    try {
      return noStore(reply).send(await scorecard.scorecard(request.params.id, request.query.weeks, request.query.ending));
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<{ Params: { id: string }; Body: Body }>('/api/ventures/nodes/:id/measurables', RATE, async (request, reply) => {
    if (!owner(request, reply) || !needId(reply, request.params.id, 'business')) return reply;
    try {
      return noStore(reply).status(201).send({ measurable: await scorecard.createMeasurable(request.params.id, pick(request.body, [...FIELDS, 'memberIds', 'source'])) });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.patch<{ Params: { mid: string }; Body: Body }>('/api/ventures/measurables/:mid', RATE, async (request, reply) => {
    if (!owner(request, reply) || !needId(reply, request.params.mid, 'measurable')) return reply;
    try {
      return noStore(reply).send({ measurable: await scorecard.updateMeasurable(request.params.mid, pick(request.body, FIELDS)) });
    } catch (err) {
      return fail(reply, err);
    }
  });

  for (const action of ['archive', 'restore'] as const) {
    app.post<{ Params: { mid: string } }>(`/api/ventures/measurables/:mid/${action}`, RATE, async (request, reply) => {
      if (!owner(request, reply) || !needId(reply, request.params.mid, 'measurable')) return reply;
      try {
        return noStore(reply).send({ measurable: await (action === 'archive' ? scorecard.archiveMeasurable(request.params.mid) : scorecard.restoreMeasurable(request.params.mid)) });
      } catch (err) {
        return fail(reply, err);
      }
    });
  }

  app.put<{ Params: { mid: string; week: string }; Body: Body }>('/api/ventures/measurables/:mid/values/:week', RATE, async (request, reply) => {
    if (!owner(request, reply) || !needId(reply, request.params.mid, 'measurable')) return reply;
    // The body must say the number or say null: a body without one is a mistake, not a request to clear the week.
    if (request.body === undefined || !('value' in request.body)) return reply.status(400).send({ error: 'value is required: a number, or null to clear the week' });
    try {
      return noStore(reply).send({ cell: await scorecard.setValue(request.params.mid, request.params.week, request.body['value']) });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.put<{ Params: { mid: string }; Body: Body }>('/api/ventures/measurables/:mid/members', RATE, async (request, reply) => {
    if (!owner(request, reply) || !needId(reply, request.params.mid, 'measurable')) return reply;
    try {
      return noStore(reply).send({ measurable: await scorecard.setMembers(request.params.mid, request.body?.['memberIds']) });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<{ Params: { mid: string }; Body: Body }>('/api/ventures/measurables/:mid/issue', RATE, async (request, reply) => {
    if (!owner(request, reply) || !needId(reply, request.params.mid, 'measurable')) return reply;
    try {
      return noStore(reply).status(201).send({ issue: await scorecard.raiseIssue(request.params.mid, request.body?.['week']) });
    } catch (err) {
      return fail(reply, err);
    }
  });
}
