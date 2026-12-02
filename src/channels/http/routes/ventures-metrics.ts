// ventures-metrics.ts — the data sources behind the scorecard (ADR-092). The owner's console only.
//
//   GET   /api/ventures/sources              — the sources, and the measures each kind offers
//   POST  /api/ventures/sources              — {kind, name?}: set up a source
//   PATCH /api/ventures/sources/:id          — {enabled?, name?}
//   GET   /api/ventures/sources/:id/options  — what the source can be asked about (locations, classes), read live
//   GET   /api/ventures/sources/:id/runs     — its latest runs
//   POST  /api/ventures/sources/:id/run      — {weeks?}: read now, or read that many weeks back; answers at once
//
// A source reads; nothing here writes to QuickBooks or any other system.

import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Logger } from '../../../logger.js';
import type { MetricStore } from '../../../ventures/metrics/metric-store.js';
import type { MetricRunner } from '../../../ventures/metrics/metric-runner.js';
import { SOURCE_KINDS } from '../../../ventures/metrics/connector.js';
import { VentureError } from '../../../ventures/venture-error.js';
import { assertSecret, type SessionStore } from '../session-auth.js';
import { isUuid } from '../../../util/uuid.js';

export interface VentureMetricRouteOptions {
  logger: Logger;
  metrics: Pick<MetricStore, 'sources' | 'source' | 'createSource' | 'updateSource' | 'runs' | 'measuresOf' | 'connectorFor'>;
  runner: Pick<MetricRunner, 'startRun'>;
  webAppBootstrapSecret: string | undefined;
  sessions: SessionStore;
}

type Body = Record<string, unknown> | undefined;

export async function ventureMetricRoutes(app: FastifyInstance, options: VentureMetricRouteOptions): Promise<void> {
  const { logger, metrics, runner, webAppBootstrapSecret, sessions } = options;
  const RATE = { bodyLimit: 4 * 1024, config: { rateLimit: { max: 60, timeWindow: '1 minute' } } };
  const owner = (request: Parameters<typeof assertSecret>[0], reply: FastifyReply): boolean => assertSecret(request, reply, webAppBootstrapSecret, sessions);
  const noStore = (reply: FastifyReply) => reply.header('Cache-Control', 'no-store');
  const fail = (reply: FastifyReply, err: unknown) => {
    if (err instanceof VentureError) {
      return reply.status(err.kind === 'not_found' ? 404 : err.kind === 'conflict' ? 409 : 400).send({ error: err.message });
    }
    logger.error({ err }, 'ventures metrics: call failed');
    return reply.status(500).send({ error: 'Internal error' });
  };
  const needId = (reply: FastifyReply, id: string): boolean => {
    if (isUuid(id)) return true;
    reply.status(400).send({ error: 'A source id is required' });
    return false;
  };

  app.get('/api/ventures/sources', RATE, async (request, reply) => {
    if (!owner(request, reply)) return reply;
    try {
      const measures = Object.fromEntries(SOURCE_KINDS.map(kind => [kind, metrics.measuresOf(kind)]));
      return noStore(reply).send({ sources: await metrics.sources(), measures, available: SOURCE_KINDS.filter(kind => metrics.connectorFor(kind) !== null) });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<{ Body: Body }>('/api/ventures/sources', RATE, async (request, reply) => {
    if (!owner(request, reply)) return reply;
    try {
      return noStore(reply).status(201).send({ source: await metrics.createSource({ kind: request.body?.['kind'], name: request.body?.['name'] }) });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.patch<{ Params: { id: string }; Body: Body }>('/api/ventures/sources/:id', RATE, async (request, reply) => {
    if (!owner(request, reply) || !needId(reply, request.params.id)) return reply;
    try {
      return noStore(reply).send({ source: await metrics.updateSource(request.params.id, { enabled: request.body?.['enabled'], name: request.body?.['name'] }) });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.get<{ Params: { id: string } }>('/api/ventures/sources/:id/options', RATE, async (request, reply) => {
    if (!owner(request, reply) || !needId(reply, request.params.id)) return reply;
    try {
      const source = await metrics.source(request.params.id);
      const connector = metrics.connectorFor(source.kind);
      if (!connector) throw new VentureError('That kind of source is not available here', 'conflict');
      return noStore(reply).send({ options: await connector.discover() });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.get<{ Params: { id: string } }>('/api/ventures/sources/:id/runs', RATE, async (request, reply) => {
    if (!owner(request, reply) || !needId(reply, request.params.id)) return reply;
    try {
      return noStore(reply).send({ runs: await metrics.runs(request.params.id) });
    } catch (err) {
      return fail(reply, err);
    }
  });

  app.post<{ Params: { id: string }; Body: Body }>('/api/ventures/sources/:id/run', RATE, async (request, reply) => {
    if (!owner(request, reply) || !needId(reply, request.params.id)) return reply;
    try {
      const weeks = request.body?.['weeks'];
      if (weeks !== undefined && typeof weeks !== 'number') throw new VentureError('weeks must be a whole number');
      const run = await runner.startRun(request.params.id, weeks === undefined ? 'manual' : 'backfill', weeks);
      if (!run) throw new VentureError('It is already being read. Try again when it has finished.', 'conflict');
      return noStore(reply).status(202).send({ run });
    } catch (err) {
      return fail(reply, err);
    }
  });
}
