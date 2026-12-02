// metric-runner.ts — runs the data sources on a schedule and on request (ADR-092). One source runs at a time (the database
// refuses a second), a run reads the last few weeks again so late entries are caught, and a run that fails leaves every number
// where it was. No model is called anywhere here.

import type { Logger } from '../../logger.js';
import { DateTime } from 'luxon';
import { VentureError } from '../venture-error.js';
import { mondayOf, weeksEndingAt } from '../weeks.js';
import { MAX_WEEKS_BACK } from '../scorecard-store.js';
import type { ConnectorRegistry } from './connector.js';
import { errorText, type MetricStore, type Run } from './metric-store.js';

export const TICK_MS = 60 * 60_000;
const FIRST_TICK_MS = 2 * 60_000;
/** A scheduled run reads this many weeks, the current one and those before it. */
export const TRAILING_WEEKS = 6;
const DAY_MS = 24 * 60 * 60_000;
const RUN_TIMEOUT_MS = 10 * 60_000;
/** After a failure the next scheduled try waits one hour, then two, four, and so on up to a day. */
export const backoffMs = (failures: number): number => Math.min(2 ** Math.max(0, failures - 1) * 60 * 60_000, DAY_MS);

export interface MetricRunnerDeps {
  store: Pick<MetricStore, 'due' | 'source' | 'begin' | 'requests' | 'write' | 'finish'>;
  connectors: ConnectorRegistry;
  logger: Logger;
  /** The instance's timezone: which day "today" is. */
  timezone: string;
  now?: () => number;
}

export class MetricRunner {
  private timer: NodeJS.Timeout | undefined;
  private first: NodeJS.Timeout | undefined;
  private ticking = false;
  private readonly live = new Set<Promise<void>>();
  private readonly abort = new AbortController();

  constructor(private readonly deps: MetricRunnerDeps) {}

  start(): void {
    this.first = setTimeout(() => void this.tick(), FIRST_TICK_MS);
    this.first.unref();
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref();
  }

  async stop(): Promise<void> {
    if (this.first) clearTimeout(this.first);
    if (this.timer) clearInterval(this.timer);
    this.abort.abort();
    await Promise.allSettled([...this.live]);
  }

  /** Run every source that is due, one after another. */
  async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      for (const source of await this.deps.store.due()) await this.runNow(source.id, 'schedule');
    } catch (err) {
      this.deps.logger.error({ err }, 'ventures metrics: the scheduled check failed');
    } finally {
      this.ticking = false;
    }
  }

  /**
   * Start a run and return it at once; the reading carries on in the background. Null when the source is already being read.
   * `weeks` reads that many weeks back (a backfill, up to what the scorecard keeps); otherwise the trailing few.
   */
  async startRun(sourceId: string, trigger: Run['trigger'], weeks?: number): Promise<Run | null> {
    const prepared = await this.prepare(sourceId, trigger, weeks);
    if (!prepared) return null;
    const work = this.execute(prepared).finally(() => this.live.delete(work));
    this.live.add(work);
    return prepared.run;
  }

  /** Run to the end. Used by the schedule, so sources go one at a time. */
  async runNow(sourceId: string, trigger: Run['trigger'], weeks?: number): Promise<void> {
    const prepared = await this.prepare(sourceId, trigger, weeks);
    if (prepared) await this.execute(prepared);
  }

  private async prepare(sourceId: string, trigger: Run['trigger'], weeks?: number) {
    const { store, connectors, timezone } = this.deps;
    if (weeks !== undefined && (!Number.isInteger(weeks) || weeks < 1 || weeks > MAX_WEEKS_BACK)) throw new VentureError(`weeks must be a whole number from 1 to ${MAX_WEEKS_BACK}`);
    const source = await store.source(sourceId);
    const connector = connectors.get(source.kind);
    if (!connector) throw new VentureError('That kind of source is not available here', 'conflict');
    const today = DateTime.fromMillis((this.deps.now ?? Date.now)(), { zone: timezone }).toISODate()!;
    const list = weeksEndingAt(mondayOf(today), weeks ?? TRAILING_WEEKS);
    const run = await store.begin(sourceId, trigger, list[0]!, list[list.length - 1]!);
    return run ? { run, sourceId, connector, today, weeks: list } : null;
  }

  private async execute(p: NonNullable<Awaited<ReturnType<MetricRunner['prepare']>>>): Promise<void> {
    const { store, logger } = this.deps;
    const timeout = AbortSignal.timeout(RUN_TIMEOUT_MS);
    const signal = AbortSignal.any([this.abort.signal, timeout]);
    try {
      const requests = await store.requests(p.sourceId);
      let points = 0;
      if (requests.length > 0) {
        await p.connector.collect(requests, p.weeks, {
          today: p.today, signal,
          emit: async (batch) => { points += await store.write(p.run.id, batch); },
        });
      }
      await store.finish(p.run.id, p.sourceId, { ok: true, measurables: requests.length, points }, DAY_MS);
      logger.info({ sourceId: p.sourceId, runId: p.run.id, measurables: requests.length, points }, 'ventures metrics: run finished');
    } catch (err) {
      logger.warn({ err, sourceId: p.sourceId, runId: p.run.id }, 'ventures metrics: run failed');
      try {
        const now = await store.source(p.sourceId);
        await store.finish(p.run.id, p.sourceId, { ok: false, error: errorText(err) }, backoffMs(now.consecutiveFailures + 1));
      } catch (inner) {
        logger.error({ err: inner, runId: p.run.id }, 'ventures metrics: could not record a failed run');
      }
    }
  }
}
