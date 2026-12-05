// proposal-store.ts — changes to a business's plan that the assistant proposes and the owner applies (ADR-096).
//
// The assistant can add goals, rocks, tasks, to-dos, issues and manual measurables, and fill in the vision's draft (never
// adopt it), and nothing else (ADR-096, ADR-097). It writes a proposal; only the owner's console applies one. A proposal is tried out when it is made (every change is run inside a
// transaction that is then rolled back), so a card is never shown for something that cannot be applied. Applying makes
// every change or none, through the same stores the owner's own pages use, so every limit and check there holds here.
// Text is stored with secrets removed (by those stores). A proposal waits 24 hours and one waits per chat.
//
// A proposal made from files the owner attached (a business plan, a pro forma) names them. Its figures carry their
// source; a weekly figure worked out from a monthly or yearly one says how; and where the files disagree, the change
// holds the choices and NO value, and the proposal cannot be applied until the owner settles each one (ADR-097).

import type { DbPool } from '../../db/connection.js';
import type { Logger } from '../../logger.js';
import type { TaskRepo } from '../../db/task-repo.js';
import { isUuid } from '../../util/uuid.js';
import { VentureError } from '../venture-error.js';
import { inOneTransaction } from './one-transaction.js';
import { TractionStore } from '../traction-store.js';
import { IssueStore } from '../issue-store.js';
import { ScorecardStore } from '../scorecard-store.js';
import { VisionStore } from '../vision-store.js';
import { emptyVision, words, type VisionContent } from '../vision-content.js';
import { ProFormaStore, cleanProForma } from '../pro-forma/pro-forma-store.js';
import { buildStatements } from '../pro-forma/engine.js';
import { calibrate, type Calibration } from '../pro-forma/calibration.js';

export const MAX_CHANGES = 60;
export const KINDS = ['goal', 'rock', 'task', 'todo', 'issue', 'measurable', 'vision', 'pro_forma'] as const;
export type ChangeKind = (typeof KINDS)[number];
export const PERIODS = ['weekly', 'monthly', 'quarterly', 'yearly'] as const;
export const FILE_KINDS = ['business_plan', 'pro_forma', 'other'] as const;
export type FileKind = (typeof FILE_KINDS)[number];
export const MAX_OPTIONS = 4;
const NOTE_LIMIT = 200;

/** One file's answer to a question the files disagree on. */
export interface ChoiceOption { value: string | number; source: string }
/** One proposed change as stored: the kind, an optional name later changes can point at, and the fields for the store. */
export interface ProposedChange {
  kind: ChangeKind;
  ref?: string;
  fields: Record<string, unknown>;
  /** Where its figures came from: a file and a page or cell. */
  source?: string;
  /** How a weekly figure was worked out from a monthly or yearly one. */
  derived?: string;
  /** For a measurable: the period its figure was stated for in the file. */
  period?: (typeof PERIODS)[number];
  /** Fields the files disagree on: each with one option per file and no value until the owner settles it. */
  choices?: Record<string, ChoiceOption[]>;
  /** What the owner chose for a field the files disagreed on, and where it came from. */
  settled?: Record<string, ChoiceOption>;
  /** The owner unticked it on the card: it is kept on the card but not made. */
  excluded?: true;
}
/** A file the proposal was made from, attached to the chat it was asked from. */
export interface SourceFile { fileId: string; kind: FileKind; filename: string }
/** What the card shows for a change. */
export interface ChangeView {
  key: string; kind: ChangeKind; title: string; detail: string;
  source?: string; derived?: string;
  choices?: Array<{ field: string; options: ChoiceOption[] }>;
  settled?: Array<{ field: string } & ChoiceOption>;
  excluded?: true;
  /** The fields the owner can change on the card, as they stand. */
  editable: Record<string, string | number>;
  /** For a pro forma: how the model built from the proposed assumptions compares with the uploaded one's totals. */
  calibration?: Calibration;
}
export interface VentureProposal {
  id: string; nodeId: string; business: string; summary: string; changes: ChangeView[]; sourceFiles: SourceFile[];
  /** How many choices are still to be settled before it can be applied. */
  openChoices: number;
  createdAt: string; expiresAt: string;
}

/** The slice of the assistant's reach that a tool may use: it can propose and nothing more. */
export interface VentureProposer {
  propose(conversationId: string, nodeId: string, summary: unknown, changes: unknown, sourceFiles?: unknown): Promise<{ id: string; changes: number; business: string; openChoices: number; calibration?: Calibration }>;
}

type Tasks = Pick<TaskRepo, 'createManualTask' | 'announceManualTask' | 'updateTask' | 'reopenTask'>;
type Announced = Parameters<TaskRepo['announceManualTask']>[0];

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const FIELDS: Record<ChangeKind, readonly string[]> = {
  goal: ['title', 'doneDefinition', 'owner', 'targetDate'],
  rock: ['title', 'doneDefinition', 'owner', 'isCompanyRock', 'quarterStart', 'dueOn', 'goalId', 'goalRef'],
  task: ['title', 'description', 'owner', 'dueOn', 'rockId', 'rockRef', 'goalId', 'goalRef'],
  todo: ['title', 'description', 'owner', 'dueOn'],
  issue: ['title', 'horizon', 'detail'],
  measurable: ['name', 'unit', 'currency', 'direction', 'target', 'targetHigh', 'owner', 'summable', 'timeAgg'],
  vision: ['content', 'mode', 'sections'],
  pro_forma: ['assumptions', 'targets'],
};
const REF = /^[A-Za-z0-9_-]{1,40}$/;

/** The vision's sections a change can name, and the single text fields a choice can be about. */
export const VISION_SECTIONS = ['coreValues', 'coreFocus', 'tenYearTarget', 'marketing', 'threeYear', 'oneYear'] as const;
const VISION_FIELDS = [
  'coreFocus.purpose', 'coreFocus.niche', 'tenYearTarget.target', 'tenYearTarget.byDate', 'marketing.targetMarket',
  'marketing.provenProcess', 'marketing.guarantee', 'threeYear.byDate', 'threeYear.revenue', 'threeYear.profit',
  'threeYear.measurables', 'oneYear.byDate', 'oneYear.revenue', 'oneYear.profit', 'oneYear.measurables',
] as const;
/** The fields of each kind a choice can stand in for: the ones that hold a figure, a date or a few words. */
const CHOICE_FIELDS: Record<ChangeKind, readonly string[]> = {
  goal: ['title', 'doneDefinition', 'targetDate'],
  rock: ['title', 'doneDefinition', 'quarterStart', 'dueOn'],
  task: ['title', 'dueOn'],
  todo: ['title', 'dueOn'],
  issue: ['title', 'detail'],
  measurable: ['target', 'targetHigh'],
  vision: VISION_FIELDS,
  pro_forma: [],
};
/** Figures that must say where they came from when the proposal was made from files. */
const FIGURES: Partial<Record<ChangeKind, readonly string[]>> = {
  measurable: ['target', 'targetHigh'],
  vision: ['threeYear.revenue', 'threeYear.profit', 'oneYear.revenue', 'oneYear.profit'],
};

const pathGet = (obj: unknown, path: string): unknown =>
  path.split('.').reduce<unknown>((at, part) => (isObj(at) ? at[part] : undefined), obj);
function pathSet(obj: Record<string, unknown>, path: string, value: unknown): void {
  const parts = path.split('.');
  let at = obj;
  for (const part of parts.slice(0, -1)) {
    if (!isObj(at[part])) at[part] = {};
    at = at[part] as Record<string, unknown>;
  }
  at[parts[parts.length - 1]!] = value;
}
const filled = (v: unknown): boolean => v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && v.length === 0);
/** Where a choice's field lives in the change: inside the vision's content, or among the fields. */
const fieldOf = (c: Pick<ProposedChange, 'kind' | 'fields'>, field: string): unknown =>
  c.kind === 'vision' ? pathGet(c.fields['content'], field) : c.fields[field];

function readChoices(raw: unknown, kind: ChangeKind, i: number): Record<string, ChoiceOption[]> | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!isObj(raw)) throw new VentureError(`Change ${i + 1}: choices must map a field to its options`);
  const out: Record<string, ChoiceOption[]> = {};
  for (const [field, options] of Object.entries(raw)) {
    if (!CHOICE_FIELDS[kind].includes(field)) throw new VentureError(`Change ${i + 1}: a ${kind} cannot hold a choice about "${field}"`);
    if (!Array.isArray(options) || options.length < 2 || options.length > MAX_OPTIONS) {
      throw new VentureError(`Change ${i + 1}: the choice about ${field} needs 2 to ${MAX_OPTIONS} options, one per file`);
    }
    out[field] = options.map((o: unknown, n) => {
      if (!isObj(o)) throw new VentureError(`Change ${i + 1}: option ${n + 1} for ${field} must be {value, source}`);
      const value = o['value'];
      if (typeof value !== 'number' && typeof value !== 'string') throw new VentureError(`Change ${i + 1}: option ${n + 1} for ${field} needs a value`);
      const source = words(o['source'], `Change ${i + 1}: the source of option ${n + 1} for ${field}`, NOTE_LIMIT);
      if (source === '') throw new VentureError(`Change ${i + 1}: option ${n + 1} for ${field} needs its source (the file, and a page or cell)`);
      return { value: typeof value === 'string' ? words(value, `Change ${i + 1}: option ${n + 1} for ${field}`, 2000) : value, source };
    });
  }
  return Object.keys(out).length ? out : undefined;
}

/**
 * The changes as the assistant sent them, kept to the fields each kind takes. Each store checks the values themselves.
 * `fromFiles` is whether the proposal was made from attached files: then every figure must say where it came from.
 */
export function readChanges(input: unknown, fromFiles = false): ProposedChange[] {
  if (!Array.isArray(input) || input.length === 0) throw new VentureError('Give at least one change');
  if (input.length > MAX_CHANGES) throw new VentureError(`Propose at most ${MAX_CHANGES} changes at a time`);
  const refs = new Set<string>();
  const changes = input.map((raw: unknown, i): ProposedChange => {
    if (!isObj(raw)) throw new VentureError(`Change ${i + 1} must be an object`);
    const kind = raw['kind'];
    if (typeof kind !== 'string' || !(KINDS as readonly string[]).includes(kind)) throw new VentureError(`Change ${i + 1}: kind must be one of ${KINDS.join(', ')}`);
    const k = kind as ChangeKind;
    const fields = Object.fromEntries(FIELDS[k].flatMap(f => (raw[f] !== undefined && raw[f] !== null ? [[f, raw[f]]] : [])));
    const change: ProposedChange = { kind: k, fields };
    if (k === 'pro_forma') {
      // Checked now with the store's own rules, so a card is never shown for assumptions it would refuse.
      cleanProForma(fields['assumptions'], fields['targets']);
      fields['targets'] = fields['targets'] ?? [];
    }
    if (k === 'vision') {
      if (!isObj(fields['content'])) throw new VentureError(`Change ${i + 1}: a vision change needs its content`);
      const mode = fields['mode'] ?? 'fill_empty';
      if (mode !== 'fill_empty' && mode !== 'replace_sections') throw new VentureError(`Change ${i + 1}: mode must be fill_empty or replace_sections`);
      fields['mode'] = mode;
      if (mode === 'replace_sections') {
        const sections = fields['sections'];
        if (!Array.isArray(sections) || sections.length === 0 || !sections.every(x => (VISION_SECTIONS as readonly unknown[]).includes(x))) {
          throw new VentureError(`Change ${i + 1}: replace_sections needs sections, from ${VISION_SECTIONS.join(', ')}`);
        }
      } else {
        delete fields['sections'];
      }
    }
    for (const [name, limit] of [['source', NOTE_LIMIT], ['derived', NOTE_LIMIT]] as const) {
      const note = words(raw[name], `Change ${i + 1}: ${name}`, limit);
      if (note !== '') change[name] = note;
    }
    if (raw['period'] !== undefined && raw['period'] !== null) {
      if (k !== 'measurable' || !(PERIODS as readonly unknown[]).includes(raw['period'])) throw new VentureError(`Change ${i + 1}: period is for a measurable, one of ${PERIODS.join(', ')}`);
      change.period = raw['period'] as ProposedChange['period'];
      if (change.period !== 'weekly' && !change.derived) {
        throw new VentureError(`Change ${i + 1}: the file states this figure ${change.period}; say how the weekly target was worked out in derived (e.g. "monthly 50000 / 4.33")`);
      }
    }
    const choices = readChoices(raw['choices'], k, i);
    if (choices) {
      // A disputed field holds no value: the owner, not the assistant, says which is right.
      for (const field of Object.keys(choices)) {
        if (filled(fieldOf(change, field))) throw new VentureError(`Change ${i + 1}: ${field} is in choices, so it must not also have a value. Leave it out and let the owner choose.`);
      }
      change.choices = choices;
    }
    if (fromFiles && !change.source) {
      const figure = (FIGURES[k] ?? []).find(f => filled(fieldOf(change, f)));
      if (figure) throw new VentureError(`Change ${i + 1}: ${figure} is a figure from the files; give its source (the file, and a page or cell)`);
    }
    if (raw['ref'] !== undefined && raw['ref'] !== null) {
      if (typeof raw['ref'] !== 'string' || !REF.test(raw['ref'])) throw new VentureError(`Change ${i + 1}: ref must be a short name of letters, digits, - or _`);
      if (k !== 'goal' && k !== 'rock') throw new VentureError(`Change ${i + 1}: only a goal or a rock can be given a ref`);
      if (refs.has(raw['ref'])) throw new VentureError(`Change ${i + 1}: the ref "${raw['ref']}" is used twice`);
      refs.add(raw['ref']);
      change.ref = raw['ref'];
    }
    // A change may only point at a goal or rock proposed before it.
    for (const [field, kindOf] of [['goalRef', 'goal'], ['rockRef', 'rock']] as const) {
      const target = fields[field];
      if (target === undefined) continue;
      const earlier = input.slice(0, i).some((c: unknown) => isObj(c) && c['kind'] === kindOf && c['ref'] === target);
      if (typeof target !== 'string' || !earlier) throw new VentureError(`Change ${i + 1}: ${field} must name a ${kindOf} proposed earlier in this list`);
    }
    return change;
  });
  if (changes.filter(c => c.kind === 'vision').length > 1) throw new VentureError('Propose at most one vision change at a time');
  if (changes.filter(c => c.kind === 'pro_forma').length > 1) throw new VentureError('Propose at most one pro forma at a time');
  return changes;
}

/** How many fields still wait for the owner to choose between the files, among the changes still ticked. */
export const openChoices = (changes: ProposedChange[]): number =>
  changes.reduce((n, c) => n + (c.excluded ? 0 : Object.keys(c.choices ?? {}).length), 0);

/** The fields the owner may change on the card. A vision is edited on the Vision tab once it is a draft. */
export const EDITABLE: Record<ChangeKind, readonly string[]> = {
  goal: ['title', 'doneDefinition', 'targetDate'],
  rock: ['title', 'doneDefinition', 'quarterStart', 'dueOn'],
  task: ['title', 'dueOn'],
  todo: ['title', 'dueOn'],
  issue: ['title', 'horizon', 'detail'],
  measurable: ['name', 'target', 'targetHigh'],
  vision: [],
  pro_forma: [],
};

/** The changes the owner left ticked, with their places in the full list. */
const ticked = (changes: ProposedChange[]): ProposedChange[] => changes.filter(c => !c.excluded);

/**
 * Unticking a goal or rock unticks what sits under it, since that could not be made without it. Returns the keys
 * unticked along the way, so the card can say so.
 */
function exclude(changes: ProposedChange[], index: number): string[] {
  const done: string[] = [];
  const walk = (i: number) => {
    const c = changes[i];
    if (!c || c.excluded) return;
    c.excluded = true;
    done.push(String(i));
    if (!c.ref) return;
    const pointer = c.kind === 'goal' ? 'goalRef' : c.kind === 'rock' ? 'rockRef' : null;
    if (!pointer) return;
    changes.forEach((d, j) => { if (d.fields[pointer] === c.ref) walk(j); });
  };
  walk(index);
  return done;
}

/** The changes with each open choice filled with its first option: what a trial run checks can be made. */
function withFirstOptions(changes: ProposedChange[]): ProposedChange[] {
  return changes.map(c => {
    if (!c.choices) return c;
    const fields: Record<string, unknown> = structuredClone(c.fields);
    for (const [field, options] of Object.entries(c.choices)) {
      if (c.kind === 'vision') pathSet(fields['content'] as Record<string, unknown>, field, options[0]!.value);
      else fields[field] = options[0]!.value;
    }
    return { ...c, fields };
  });
}

/** The vision to save as the draft: the draft or current words, with the proposed ones filled in or put in place. */
export function mergeVision(base: VisionContent, proposed: Record<string, unknown>, mode: 'fill_empty' | 'replace_sections', sections: readonly string[] = []): Record<string, unknown> {
  const merged = structuredClone(base) as unknown as Record<string, unknown>;
  for (const section of VISION_SECTIONS) {
    const next = proposed[section];
    if (next === undefined || next === null) continue;
    if (mode === 'replace_sections') {
      if (sections.includes(section)) merged[section] = structuredClone(next);
      continue;
    }
    const have = merged[section];
    if (Array.isArray(next) || !isObj(next) || !isObj(have)) {
      if (!filled(have)) merged[section] = structuredClone(next);
      continue;
    }
    for (const [field, value] of Object.entries(next)) {
      if (!filled(have[field])) have[field] = structuredClone(value);
    }
  }
  return merged;
}

/** The fields of a change without the ones that point at another item: those are resolved separately. */
const without = (f: Record<string, unknown>, drop: readonly string[]): Record<string, unknown> =>
  Object.fromEntries(Object.entries(f).filter(([k]) => !drop.includes(k)));

const text = (v: unknown): string => (typeof v === 'string' ? v : '');

const SECTION_NAMES: Record<(typeof VISION_SECTIONS)[number], string> = {
  coreValues: 'core values', coreFocus: 'core focus', tenYearTarget: '10-year target', marketing: 'marketing strategy', threeYear: '3-year picture', oneYear: '1-year plan',
};

/** A short line for the card: where a change goes and what it asks, its source, and any choice still open. */
export function describe(c: ProposedChange, index: number): ChangeView {
  const editable = Object.fromEntries(EDITABLE[c.kind].flatMap(f => {
    const v = c.fields[f];
    return typeof v === 'string' || typeof v === 'number' ? [[f, v]] : [];
  }));
  return {
    key: String(index), ...line(c), editable,
    ...(c.source ? { source: c.source } : {}),
    ...(c.derived ? { derived: c.derived } : {}),
    ...(c.choices ? { choices: Object.entries(c.choices).map(([field, options]) => ({ field, options })) } : {}),
    ...(c.settled ? { settled: Object.entries(c.settled).map(([field, chosen]) => ({ field, ...chosen })) } : {}),
    ...(c.excluded ? { excluded: true as const } : {}),
    ...(c.kind === 'pro_forma' ? proFormaCheck(c) : {}),
  };
}

/** The pro forma the assumptions build, against the uploaded one's totals: worked out here, in code, every time. */
export function proFormaCheck(c: ProposedChange): { calibration?: Calibration } {
  const { assumptions, targets } = cleanProForma(c.fields['assumptions'], c.fields['targets']);
  return targets.length ? { calibration: calibrate(buildStatements(assumptions), targets) } : {};
}

function line(c: ProposedChange): Pick<ChangeView, 'kind' | 'title' | 'detail'> {
  const f = c.fields;
  switch (c.kind) {
    case 'goal': return { kind: c.kind, title: text(f['title']), detail: `${text(f['owner'])}, by ${text(f['targetDate'])}` };
    case 'rock': return { kind: c.kind, title: text(f['title']), detail: `${text(f['owner'])}, quarter from ${text(f['quarterStart'])}${f['goalRef'] !== undefined || f['goalId'] !== undefined ? ', under a goal' : ''}` };
    case 'task': return { kind: c.kind, title: text(f['title']), detail: `${text(f['owner'])}${f['dueOn'] !== undefined ? `, due ${text(f['dueOn'])}` : ''}, under a ${f['rockId'] !== undefined || f['rockRef'] !== undefined ? 'rock' : 'goal'}` };
    case 'todo': return { kind: c.kind, title: text(f['title']), detail: `${text(f['owner'])}${f['dueOn'] !== undefined ? `, due ${text(f['dueOn'])}` : ', due in a week'}` };
    case 'issue': return { kind: c.kind, title: text(f['title']), detail: text(f['horizon']).replace('_', ' ') };
    case 'measurable': {
      const target = f['target'] !== undefined ? `, target ${String(f['target'])}${f['targetHigh'] !== undefined ? ` to ${String(f['targetHigh'])}` : ''}` : '';
      return { kind: c.kind, title: text(f['name']), detail: `${text(f['unit'])}${target}, typed in weekly` };
    }
    case 'pro_forma': {
      const a = isObj(f['assumptions']) ? f['assumptions'] : {};
      const count = (k: string) => (Array.isArray(a[k]) ? (a[k] as unknown[]).length : 0);
      return {
        kind: c.kind, title: 'Pro forma draft',
        detail: `${String(a['years'] ?? 3)} years from ${text(a['startMonth'])}: ${count('revenue')} revenue lines, ${count('staff')} roles, ${count('expenses')} expenses; lands as a draft, never adopted`,
      };
    }
    case 'vision': {
      const content = isObj(f['content']) ? f['content'] : {};
      const named = VISION_SECTIONS.filter(sec => filled(content[sec]) || Object.keys(c.choices ?? {}).some(k => k.startsWith(`${sec}.`)));
      const how = f['mode'] === 'replace_sections' ? `replaces ${((f['sections'] as string[] | undefined) ?? []).map(x => SECTION_NAMES[x as keyof typeof SECTION_NAMES]).join(', ')} in the draft` : 'fills empty fields of the draft';
      return { kind: c.kind, title: 'Vision draft', detail: `${named.map(x => SECTION_NAMES[x]).join(', ') || 'nothing'}; ${how}, never adopted` };
    }
  }
}

interface Row {
  id: string; node_id: string; business: string; summary: string; changes: ProposedChange[]; source_files: SourceFile[]; created_at: Date; expires_at: Date;
}
const ROW = `p.id, p.node_id, n.name AS business, p.summary, p.changes, p.source_files, p.created_at, p.expires_at`;

export class VentureProposalStore {
  constructor(
    private readonly pool: DbPool,
    private readonly tasks: Tasks,
    private readonly logger: Logger,
    private readonly timezone = 'UTC',
  ) {}

  /**
   * The files a proposal says it was made from: each attached to this chat, named once, with what it is. The file
   * name is taken from the chat's record, never from the assistant.
   */
  private async readSourceFiles(conversationId: string, input: unknown): Promise<SourceFile[]> {
    if (input === undefined || input === null) return [];
    if (!Array.isArray(input) || input.length > 4) throw new VentureError('sourceFileIds must list at most 4 attached files');
    const out: SourceFile[] = [];
    for (const [n, raw] of input.entries()) {
      if (!isObj(raw) || !isUuid(raw['fileId'])) throw new VentureError(`sourceFileIds ${n + 1}: give {fileId, kind} for a file plan-document-read listed`);
      const kind = raw['kind'];
      if (!(FILE_KINDS as readonly unknown[]).includes(kind)) throw new VentureError(`sourceFileIds ${n + 1}: kind must be one of ${FILE_KINDS.join(', ')}`);
      if (out.some(f => f.fileId === raw['fileId'])) throw new VentureError(`sourceFileIds ${n + 1}: that file is named twice`);
      const found = await this.pool.query<{ filename: string }>(
        `SELECT filename FROM chat_files WHERE id = $1 AND conversation_id = $2 AND status = 'attached'`, [raw['fileId'], conversationId]);
      if (!found.rows[0]) throw new VentureError(`sourceFileIds ${n + 1}: no such file is attached to this chat`);
      out.push({ fileId: raw['fileId'], kind: kind as FileKind, filename: found.rows[0].filename });
    }
    return out;
  }

  /** The assistant's call: record the changes for the owner to look at, replacing any still waiting in this chat. Changes nothing else. */
  async propose(conversationId: string, nodeId: string, summary: unknown, input: unknown, sourceFilesInput?: unknown): Promise<{ id: string; changes: number; business: string; openChoices: number; calibration?: Calibration }> {
    if (!isUuid(nodeId)) throw new VentureError('A business id is required');
    const sourceFiles = await this.readSourceFiles(conversationId, sourceFilesInput);
    const changes = readChanges(input, sourceFiles.length > 0);
    const note = words(summary, 'The summary', 500);
    const proForma = changes.find(c => c.kind === 'pro_forma');
    if (proForma) {
      const sheets = sourceFiles.filter(f => f.kind === 'pro_forma');
      const targets = Array.isArray(proForma.fields['targets']) ? proForma.fields['targets'] : [];
      // Read from an uploaded pro forma, the model must be checked against it: its totals are not optional.
      if (sheets.length > 0) {
        const years = Number((proForma.fields['assumptions'] as Record<string, unknown>)['years'] ?? 3);
        const covered = new Set(targets.map(t => (isObj(t) ? t['year'] : null)));
        const missing = Array.from({ length: years }, (_, y) => y + 1).filter(y => !covered.has(y));
        if (missing.length) {
          throw new VentureError(`The assumptions come from ${sheets.map(f => f.filename).join(', ')}: give its totals as targets for every year (missing year ${missing.join(', ')}), at least revenue, net income and cash, each with its cell. They are how the model is checked against the file.`);
        }
      }
      proForma.fields['origin'] = sourceFiles.length ? `Read from ${sourceFiles.map(f => f.filename).join(', ')} by the Project Manager` : 'Proposed by the Project Manager';
    }
    // Try every change now: a card is only shown for what can be applied. Nothing is kept. An open choice is tried with
    // its first option, so a choice that cannot be made at all is refused here, not at Apply.
    await this.run(nodeId, withFirstOptions(changes), 'rollback', sourceFiles.length > 0 ? null : undefined);
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`UPDATE venture_proposals SET status = 'replaced', decided_at = now() WHERE conversation_id = $1 AND status = 'pending'`, [conversationId]);
      const made = await client.query<{ id: string }>(
        'INSERT INTO venture_proposals (conversation_id, node_id, summary, changes, source_files) VALUES ($1, $2, $3, $4, $5) RETURNING id',
        [conversationId, nodeId, note, JSON.stringify(changes), JSON.stringify(sourceFiles)]);
      await client.query('COMMIT');
      const business = await this.pool.query<{ name: string }>('SELECT name FROM venture_nodes WHERE id = $1', [nodeId]);
      const calibration = proForma ? proFormaCheck(proForma).calibration : undefined;
      return { id: made.rows[0]!.id, changes: changes.length, business: business.rows[0]?.name ?? '', openChoices: openChoices(changes), ...(calibration ? { calibration } : {}) };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /** The proposal waiting in this chat, if any. */
  async pending(conversationId: string): Promise<VentureProposal | null> {
    const { rows } = await this.pool.query<Row>(
      `SELECT ${ROW} FROM venture_proposals p JOIN venture_nodes n ON n.id = p.node_id
       WHERE p.conversation_id = $1 AND p.status = 'pending' AND p.expires_at > now()`, [conversationId]);
    const r = rows[0];
    return r ? {
      id: r.id, nodeId: r.node_id, business: r.business, summary: r.summary, changes: r.changes.map((c, i) => describe(c, i)), sourceFiles: r.source_files,
      openChoices: openChoices(r.changes), createdAt: r.created_at.toISOString(), expiresAt: r.expires_at.toISOString(),
    } : null;
  }

  async discard(id: string, conversationId: string): Promise<void> {
    const done = await this.pool.query(
      `UPDATE venture_proposals SET status = 'discarded', decided_at = now() WHERE id = $1 AND conversation_id = $2 AND status = 'pending'`, [id, conversationId]);
    if (!done.rowCount) throw new VentureError('That proposal is no longer waiting', 'conflict');
  }

  /**
   * The owner's changes on the card: untick or tick items, change an item's fields, settle a choice between the
   * files, relabel a source file. The revised proposal is tried out again before it is kept, so the card never offers
   * Apply for something that cannot be made. Only the owner's console can call this.
   */
  async revise(id: string, conversationId: string, input: unknown): Promise<{ proposal: VentureProposal; alsoUnticked: string[] }> {
    if (!isObj(input)) throw new VentureError('Say what to change');
    const found = await this.waiting(id, conversationId);
    const changes = structuredClone(found.changes);
    const files = structuredClone(found.source_files);
    const keyOf = (key: unknown): number => {
      const n = typeof key === 'string' && /^\d+$/.test(key) ? Number(key) : -1;
      if (!changes[n]) throw new VentureError(`No item ${String(key)} on this card`);
      return n;
    };
    const alsoUnticked: string[] = [];
    for (const key of Array.isArray(input['exclude']) ? input['exclude'] : []) {
      const n = keyOf(key);
      alsoUnticked.push(...exclude(changes, n).filter(k => k !== String(n)));
    }
    for (const key of Array.isArray(input['include']) ? input['include'] : []) {
      const c = changes[keyOf(key)]!;
      for (const [pointer, kind] of [['goalRef', 'goal'], ['rockRef', 'rock']] as const) {
        const parent = changes.find(d => d.kind === kind && d.ref !== undefined && d.ref === c.fields[pointer]);
        if (parent?.excluded) throw new VentureError(`Tick its ${kind} "${String(parent.fields['title'] ?? '')}" first: it goes under it`);
      }
      delete c.excluded;
    }
    if (isObj(input['edits'])) {
      for (const [key, fieldsIn] of Object.entries(input['edits'])) {
        const c = changes[keyOf(key)]!;
        if (!isObj(fieldsIn)) throw new VentureError(`The edits for item ${key} must be fields and values`);
        for (const [field, value] of Object.entries(fieldsIn)) {
          if (!EDITABLE[c.kind].includes(field)) throw new VentureError(`${field} of a ${c.kind} cannot be changed here`);
          if (c.choices?.[field]) throw new VentureError(`${field} is a choice between the files: choose one of them, or type a value there`);
          if (value === null || value === '') delete c.fields[field];
          else if (typeof value === 'string' || typeof value === 'number') c.fields[field] = value;
          else throw new VentureError(`${field} must be text or a number`);
        }
      }
    }
    if (isObj(input['settle'])) {
      for (const [key, answers] of Object.entries(input['settle'])) {
        const c = changes[keyOf(key)]!;
        if (!isObj(answers)) throw new VentureError(`The answers for item ${key} must name the field`);
        for (const [field, answer] of Object.entries(answers)) {
          const options = c.choices?.[field];
          if (!options) throw new VentureError(`There is no open choice about ${field} on item ${key}`);
          let chosen: ChoiceOption;
          if (isObj(answer) && typeof answer['option'] === 'number' && options[answer['option']]) chosen = options[answer['option']]!;
          else if (isObj(answer) && (typeof answer['value'] === 'string' || typeof answer['value'] === 'number') && answer['value'] !== '') {
            chosen = { value: typeof answer['value'] === 'string' ? words(answer['value'], field, 2000) : answer['value'], source: 'typed by the owner' };
          } else throw new VentureError(`Choose one of the options for ${field}, or type a value`);
          if (c.kind === 'vision') pathSet(c.fields['content'] as Record<string, unknown>, field, chosen.value);
          else c.fields[field] = chosen.value;
          c.settled = { ...(c.settled ?? {}), [field]: chosen };
          delete c.choices![field];
          if (Object.keys(c.choices!).length === 0) delete c.choices;
        }
      }
    }
    if (isObj(input['fileKinds'])) {
      for (const [fileId, kind] of Object.entries(input['fileKinds'])) {
        const file = files.find(f => f.fileId === fileId);
        if (!file || !(FILE_KINDS as readonly unknown[]).includes(kind)) throw new VentureError('Name one of the proposal\'s files and one of: business plan, pro forma, other');
        file.kind = kind as FileKind;
      }
    }
    if (ticked(changes).length > 0) await this.run(found.node_id, withFirstOptions(ticked(changes)), 'rollback', files.length > 0 ? null : undefined);
    const kept = await this.pool.query(
      `UPDATE venture_proposals SET changes = $3, source_files = $4 WHERE id = $1 AND conversation_id = $2 AND status = 'pending' AND expires_at > now()`,
      [id, conversationId, JSON.stringify(changes), JSON.stringify(files)]);
    if (!kept.rowCount) throw new VentureError('That proposal is no longer waiting', 'conflict');
    return { proposal: (await this.pending(conversationId))!, alsoUnticked };
  }

  /** Files the proposal's source files to its business without making any change. The proposal keeps waiting. */
  async saveFiles(id: string, conversationId: string): Promise<{ filed: number; alreadyThere: number; business: string }> {
    const found = await this.waiting(id, conversationId);
    if (found.source_files.length === 0) throw new VentureError('This proposal was not made from attached files');
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const done = await this.file(client, found, conversationId);
      await client.query('COMMIT');
      return { ...done, business: found.business };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /** The proposal waiting in this chat by its id, or a conflict saying it is not. */
  private async waiting(id: string, conversationId: string): Promise<Row> {
    if (!isUuid(id)) throw new VentureError('Bad proposal id');
    const { rows } = await this.pool.query<Row>(
      `SELECT ${ROW} FROM venture_proposals p JOIN venture_nodes n ON n.id = p.node_id
       WHERE p.id = $1 AND p.conversation_id = $2 AND p.status = 'pending' AND p.expires_at > now()`, [id, conversationId]);
    if (!rows[0]) throw new VentureError('That proposal is no longer waiting', 'conflict');
    return rows[0];
  }

  /**
   * Copies the proposal's source files from the chat to its business, with the kind the owner gave each. A file the
   * business already keeps (the same bytes) is not stored twice; a file gone from the chat (its 7 days up) is skipped.
   */
  private async file(db: Pick<DbPool, 'query'>, found: Row, conversationId: string): Promise<{ filed: number; alreadyThere: number }> {
    let filed = 0;
    let alreadyThere = 0;
    for (const f of found.source_files) {
      const made = await db.query(
        `INSERT INTO venture_files (node_id, filename, format, kind, bytes, sha256, text, pages, uploaded_from, proposal_id)
         SELECT $1, c.filename, c.format, $2, c.bytes, c.sha256, c.text, c.pages, 'chat', $3 FROM chat_files c
         WHERE c.id = $4 AND c.conversation_id = $5
         ON CONFLICT (node_id, sha256) WHERE archived_at IS NULL DO NOTHING`,
        [found.node_id, f.kind, found.id, f.fileId, conversationId]);
      const exists = await db.query(`UPDATE chat_files SET status = 'filed' WHERE id = $1 AND conversation_id = $2 RETURNING id`, [f.fileId, conversationId]);
      if (made.rowCount) filed += 1;
      else if (exists.rowCount) alreadyThere += 1;
    }
    if (filed) this.logger.info({ nodeId: found.node_id, proposalId: found.id, filed }, 'ventures: files filed to a business');
    return { filed, alreadyThere };
  }

  /** The owner's approval: every ticked change, or none, and the files it came from kept with the business. */
  async apply(id: string, conversationId: string): Promise<{ applied: number; business: string; filed: number }> {
    const found = await this.waiting(id, conversationId);
    const making = ticked(found.changes);
    if (making.length === 0) throw new VentureError('Nothing on the card is ticked. Tick what you want made, or discard the proposal.');
    // The owner, not the assistant, says which file is right: nothing is made while a choice is open.
    const open = openChoices(found.changes);
    if (open > 0) {
      throw new VentureError(`${open} ${open === 1 ? 'question is' : 'questions are'} still open where the files disagree. Choose a value on the card, or untick ${open === 1 ? 'that item' : 'those items'}, first.`, 'conflict');
    }
    let announced: Announced[];
    let filed = 0;
    try {
      announced = await inOneTransaction(this.pool, async (shared) => {
        // Taken inside the transaction, so two presses of Apply cannot both go through.
        const taken = await shared.query(
          `UPDATE venture_proposals SET status = 'applied', decided_at = now() WHERE id = $1 AND status = 'pending' AND expires_at > now()`, [id]);
        if (!taken.rowCount) throw new VentureError('That proposal is no longer waiting', 'conflict');
        const made = await this.make(shared as DbPool, found.node_id, making, found.source_files.length > 0 ? found.id : undefined);
        // The files go with the changes: kept together, or neither.
        filed = (await this.file(shared, found, conversationId)).filed;
        return made;
      });
    } catch (err) {
      if (err instanceof VentureError) {
        throw new VentureError(`${err.message}. Nothing was changed. Ask for a new proposal if the plan has moved on.`, err.kind === 'not_found' ? 'conflict' : err.kind);
      }
      throw err;
    }
    // Told about only once the changes are kept.
    for (const task of announced) {
      try {
        await this.tasks.announceManualTask(task);
      } catch (err) {
        this.logger.error({ err }, 'ventures: a task made from a proposal could not be announced');
      }
    }
    return { applied: making.length, business: found.business, filed };
  }

  private async run(nodeId: string, changes: ProposedChange[], outcome: 'commit' | 'rollback', importRef?: string | null): Promise<void> {
    await inOneTransaction(this.pool, shared => this.make(shared as DbPool, nodeId, changes, importRef), outcome);
  }

  /**
   * Makes each change through the owner's own stores, on one connection. Returns the tasks made, to announce once kept.
   * `importRef` is set (the proposal's id, or null on a trial run) when the proposal was made from attached files: its
   * issues are then marked as coming from an import.
   */
  private async make(pool: DbPool, nodeId: string, changes: ProposedChange[], importRef?: string | null): Promise<Announced[]> {
    const announced: Announced[] = [];
    const tasks: Tasks = {
      createManualTask: (input, client) => this.tasks.createManualTask(input, client),
      announceManualTask: async (task) => { announced.push(task); },
      updateTask: (...a) => this.tasks.updateTask(...a),
      reopenTask: (...a) => this.tasks.reopenTask(...a),
    };
    const traction = new TractionStore(pool, tasks, this.timezone);
    const issues = new IssueStore(pool);
    const scorecard = new ScorecardStore(pool, issues, this.timezone);
    const vision = new VisionStore(pool);
    const proForma = new ProFormaStore(pool);
    const made = new Map<string, string>();
    const inThisBusiness = async (table: 'venture_goals' | 'venture_rocks', itemId: unknown, what: string): Promise<string> => {
      if (!isUuid(itemId)) throw new VentureError(`${what} is not an id`);
      const found = await pool.query<{ node_id: string }>(`SELECT node_id FROM ${table} WHERE id = $1`, [itemId]);
      if (!found.rows[0]) throw new VentureError(`No such ${what.toLowerCase()}`, 'not_found');
      if (found.rows[0].node_id !== nodeId) throw new VentureError(`That ${what.toLowerCase()} belongs to another business`);
      return itemId;
    };
    const pointer = async (f: Record<string, unknown>, id: string, ref: string, table: 'venture_goals' | 'venture_rocks', what: string): Promise<string | null> => {
      if (f[ref] !== undefined) return made.get(`${what}:${f[ref] as string}`) ?? null;
      return f[id] === undefined ? null : inThisBusiness(table, f[id], what);
    };
    for (const [i, change] of changes.entries()) {
      try {
        await makeOne(change);
      } catch (err) {
        // Say which change a store refused, so the agent can correct that one rather than resend the same call.
        if (err instanceof VentureError) throw new VentureError(`Change ${i + 1} (${change.kind}): ${err.message}`, err.kind);
        throw err;
      }
    }
    return announced;

    async function makeOne(change: ProposedChange): Promise<void> {
      const f = change.fields;
      switch (change.kind) {
        case 'goal': {
          const goal = await traction.createGoal(nodeId, f);
          if (change.ref) made.set(`Goal:${change.ref}`, goal.id);
          break;
        }
        case 'rock': {
          const goalId = await pointer(f, 'goalId', 'goalRef', 'venture_goals', 'Goal');
          const rock = await traction.createRock(nodeId, { ...without(f, ['goalId', 'goalRef']), ...(goalId !== null ? { goalId } : {}) });
          if (change.ref) made.set(`Rock:${change.ref}`, rock.id);
          break;
        }
        case 'task': {
          const rockId = await pointer(f, 'rockId', 'rockRef', 'venture_rocks', 'Rock');
          const goalId = rockId === null ? await pointer(f, 'goalId', 'goalRef', 'venture_goals', 'Goal') : null;
          if (rockId === null && goalId === null) throw new VentureError('A task needs a rock or a goal to go under');
          await traction.createTask(rockId !== null ? { rockId } : { goalId: goalId! }, without(f, ['rockId', 'rockRef', 'goalId', 'goalRef']));
          break;
        }
        case 'todo':
          await traction.createTask({ todoNodeId: nodeId }, f);
          break;
        case 'issue':
          if (importRef === undefined) await issues.create(nodeId, { ...f, raisedBy: 'curia' });
          else await issues.createFrom(nodeId, { ...f, raisedBy: 'curia' }, { source: 'import', sourceRef: importRef });
          break;
        case 'measurable':
          await scorecard.createMeasurable(nodeId, f);
          break;
        case 'vision': {
          // Only ever the draft: the owner adopts it on the Vision tab.
          const now = await vision.get(nodeId);
          const base = now.draft?.content ?? now.current?.content ?? emptyVision();
          const merged = mergeVision(base, f['content'] as Record<string, unknown>, f['mode'] as 'fill_empty' | 'replace_sections', (f['sections'] as string[] | undefined) ?? []);
          await vision.saveDraft(nodeId, merged, now.draft?.revision ?? null);
          break;
        }
        case 'pro_forma': {
          // Only ever the draft, replacing one being written: the owner adopts it on the Pro forma tab.
          const draft = await pool.query<{ revision: number }>(`SELECT revision FROM venture_pro_forma_versions WHERE node_id = $1 AND status = 'draft'`, [nodeId]);
          await proForma.saveDraft(nodeId, f['assumptions'], f['targets'], draft.rows[0]?.revision ?? null, typeof f['origin'] === 'string' ? f['origin'] : 'Proposed by the Project Manager', pool);
          break;
        }
      }
    }
  }
}
