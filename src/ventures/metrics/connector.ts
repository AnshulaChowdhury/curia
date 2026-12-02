// connector.ts — what a data source offers the scorecard (ADR-092). A connector knows how to read a few named measures from one
// kind of source for a run of weeks; the runner decides when, writes what it finds beside what the owner typed, and handles
// failure. A connector never writes to the database, never sees another connector's credentials, and never throws away what
// it has already handed over: it passes each week's points on as it goes, so a long read that fails late still keeps its start.

import type { TimeAgg, Unit } from '../scorecard-store.js';

export const SOURCE_KINDS = ['quickbooks'] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];

/** One number a source can give. `params` names which of the source's choices (a location, a class) the measure takes. */
export interface MeasureSpec {
  key: string;
  label: string;
  unit: Unit;
  summable: boolean;
  timeAgg: TimeAgg;
  /** A balance as of now: kept for the current week only, never read again for a week that has passed. */
  captureOnly: boolean;
  params: readonly string[];
}

/** A measurable the run is to fill. */
export interface CollectRequest { measurableId: string; measureKey: string; params: Record<string, string> }

/** One week's number for one measurable. A null value with state `missing` means the source answered with no number. */
export interface Point { measurableId: string; week: string; value: number | null; state: 'ok' | 'partial' | 'missing'; provisional: boolean }

export interface CollectContext {
  /** Today in the instance's timezone, `YYYY-MM-DD`. */
  today: string;
  signal: AbortSignal;
  /** Hand over finished points. Called as each week is read. */
  emit: (points: Point[]) => Promise<void>;
}

export interface SourceOptions {
  connected: boolean;
  /** Why it is not connected, in words the owner can act on. */
  message: string | null;
  /** The currency the source reports money in, when it says. */
  currency: string | null;
  /** The choices a measure's parameters take, by parameter name. */
  choices: Record<string, Array<{ id: string; name: string }>>;
}

export interface MetricConnector {
  kind: SourceKind;
  measures(): readonly MeasureSpec[];
  discover(): Promise<SourceOptions>;
  /** The parameters to keep for this measure, or a VentureError saying what is wrong. */
  validate(measureKey: string, params: unknown): Record<string, string>;
  /** Read these weeks (Mondays, oldest first) for these measurables, handing points over through `ctx.emit`. */
  collect(requests: CollectRequest[], weeks: string[], ctx: CollectContext): Promise<void>;
}

/** The connectors this instance has, by kind. */
export type ConnectorRegistry = ReadonlyMap<SourceKind, MetricConnector>;

/** A week this recent can still change in the books as late entries arrive. */
export const PROVISIONAL_DAYS = 14;
