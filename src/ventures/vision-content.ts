// vision-content.ts — the shape of a business's vision, and the one function that turns whatever arrives (the owner's
// form, later an applied proposal) into stored content. Everything is plain text, rendered as text only; anything
// shaped like a password, key or token is removed before it is stored (ADR-070). Too long is refused, never cut, and
// unknown fields are dropped, so the stored shape cannot drift.

import { randomUUID } from 'node:crypto';
import { redactSecrets } from '../security/redact-secrets.js';
import { isUuid } from '../util/uuid.js';
import { VentureError } from './venture-error.js';

export const MAX_CORE_VALUES = 8;
export const MAX_UNIQUES = 5;
export const MAX_PICTURE_LINES = 15;
export const SHORT_LIMIT = 200;
export const LONG_LIMIT = 2000;
/** All the vision's text together, so one business cannot grow without bound. */
export const MAX_VISION_CHARACTERS = 16_000;

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export interface CoreValue { id: string; name: string; description: string }

/** One look ahead (three years, one year): when, the headline figures, and what is true by then. */
export interface Horizon { byDate: string; revenue: string; profit: string; measurables: string }

export interface VisionContent {
  coreValues: CoreValue[];
  /** Why the business exists, and the one thing it does best. */
  coreFocus: { purpose: string; niche: string };
  /** The big, long-range target (the BHAG). */
  tenYearTarget: { target: string; byDate: string };
  marketing: { targetMarket: string; uniques: string[]; provenProcess: string; guarantee: string };
  threeYear: Horizon & { picture: string[] };
  oneYear: Horizon;
}

export function emptyVision(): VisionContent {
  const horizon: Horizon = { byDate: '', revenue: '', profit: '', measurables: '' };
  return {
    coreValues: [],
    coreFocus: { purpose: '', niche: '' },
    tenYearTarget: { target: '', byDate: '' },
    marketing: { targetMarket: '', uniques: [], provenProcess: '', guarantee: '' },
    threeYear: { ...horizon, picture: [] },
    oneYear: { ...horizon },
  };
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Line breaks kept, other control characters turned into spaces, secrets removed. */
export function words(v: unknown, label: string, max: number): string {
  if (v === undefined || v === null) return '';
  if (typeof v !== 'string') throw new VentureError(`${label} must be text`);
  const text = redactSecrets(v.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim());
  // Counted by character, as a person counts, not by UTF-16 unit.
  if ([...text].length > max) throw new VentureError(`${label} can be at most ${max} characters`);
  return text;
}

export function day(v: unknown, label: string): string {
  const text = words(v, label, 10);
  if (text === '') return '';
  const real = DATE.test(text) && !Number.isNaN(Date.parse(`${text}T00:00:00Z`)) && new Date(`${text}T00:00:00Z`).toISOString().startsWith(text);
  if (!real) throw new VentureError(`${label} must be a date written YYYY-MM-DD`);
  return text;
}

function list(v: unknown, label: string, max: number): unknown[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw new VentureError(`${label} must be a list`);
  if (v.length > max) throw new VentureError(`${label} can have at most ${max} entries`);
  return v;
}

function section(v: unknown, label: string): Record<string, unknown> {
  if (v === undefined || v === null) return {};
  if (!isObj(v)) throw new VentureError(`${label} must be an object`);
  return v;
}

function horizon(v: Record<string, unknown>, label: string): Horizon {
  return {
    byDate: day(v['byDate'], `${label} date`),
    revenue: words(v['revenue'], `${label} revenue`, SHORT_LIMIT),
    profit: words(v['profit'], `${label} profit`, SHORT_LIMIT),
    measurables: words(v['measurables'], `${label} measurables`, LONG_LIMIT),
  };
}

/** The text to store for a vision, or a VentureError saying what is wrong. Missing sections become empty ones. */
export function cleanVision(input: unknown): VisionContent {
  if (!isObj(input)) throw new VentureError('The vision must be an object');
  const seen = new Set<string>();
  const coreValues = list(input['coreValues'], 'Core values', MAX_CORE_VALUES).map((raw, i) => {
    if (!isObj(raw)) throw new VentureError(`Core value ${i + 1} must be an object`);
    const name = words(raw['name'], `Core value ${i + 1}`, 80);
    const description = words(raw['description'], `Core value ${i + 1} description`, 400);
    // A value keeps its id across edits, so later reviews can point at it; a new one gets one here.
    let id = isUuid(raw['id']) ? raw['id'].toLowerCase() : randomUUID();
    if (seen.has(id)) id = randomUUID();
    seen.add(id);
    return { id, name, description };
  }).filter(v => v.name !== '' || v.description !== '');
  for (const v of coreValues) if (v.name === '') throw new VentureError('Every core value needs a name');

  const focus = section(input['coreFocus'], 'Core focus');
  const ten = section(input['tenYearTarget'], '10-year target');
  const marketing = section(input['marketing'], 'Marketing strategy');
  const three = section(input['threeYear'], '3-year picture');
  const one = section(input['oneYear'], '1-year plan');

  const content: VisionContent = {
    coreValues,
    coreFocus: { purpose: words(focus['purpose'], 'Purpose', LONG_LIMIT), niche: words(focus['niche'], 'Niche', LONG_LIMIT) },
    tenYearTarget: { target: words(ten['target'], '10-year target', LONG_LIMIT), byDate: day(ten['byDate'], '10-year target date') },
    marketing: {
      targetMarket: words(marketing['targetMarket'], 'Target market', LONG_LIMIT),
      uniques: list(marketing['uniques'], 'Uniques', MAX_UNIQUES).map((u, i) => words(u, `Unique ${i + 1}`, SHORT_LIMIT)).filter(u => u !== ''),
      provenProcess: words(marketing['provenProcess'], 'Proven process', LONG_LIMIT),
      guarantee: words(marketing['guarantee'], 'Guarantee', SHORT_LIMIT),
    },
    threeYear: {
      ...horizon(three, '3-year'),
      picture: list(three['picture'], '3-year picture', MAX_PICTURE_LINES).map((l, i) => words(l, `Picture line ${i + 1}`, SHORT_LIMIT)).filter(l => l !== ''),
    },
    oneYear: horizon(one, '1-year'),
  };
  if (visionCharacters(content) > MAX_VISION_CHARACTERS) throw new VentureError(`The vision can be at most ${MAX_VISION_CHARACTERS} characters in all`);
  return content;
}

/** Every piece of text in the vision, in order. */
function texts(c: VisionContent): string[] {
  const h = (x: Horizon) => [x.byDate, x.revenue, x.profit, x.measurables];
  return [
    ...c.coreValues.flatMap(v => [v.name, v.description]),
    c.coreFocus.purpose, c.coreFocus.niche, c.tenYearTarget.target, c.tenYearTarget.byDate,
    c.marketing.targetMarket, ...c.marketing.uniques, c.marketing.provenProcess, c.marketing.guarantee,
    ...h(c.threeYear), ...c.threeYear.picture, ...h(c.oneYear),
  ];
}

const visionCharacters = (c: VisionContent): number => texts(c).reduce((n, t) => n + [...t].length, 0);

/** True when nothing has been written, so there is nothing to adopt. */
export const visionIsBlank = (c: VisionContent): boolean => texts(c).every(t => t === '');
