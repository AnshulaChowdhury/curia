// proposal-store.ts — changes to a business's plan that the assistant proposes and the owner applies (ADR-096).
//
// The assistant can add goals, rocks, tasks, to-dos, issues and manual measurables, and nothing else. It writes a
// proposal; only the owner's console applies one. A proposal is tried out when it is made (every change is run inside a
// transaction that is then rolled back), so a card is never shown for something that cannot be applied. Applying makes
// every change or none, through the same stores the owner's own pages use, so every limit and check there holds here.
// Text is stored with secrets removed (by those stores). A proposal waits 24 hours and one waits per chat.

import type { DbPool } from '../../db/connection.js';
import type { Logger } from '../../logger.js';
import type { TaskRepo } from '../../db/task-repo.js';
import { isUuid } from '../../util/uuid.js';
import { VentureError } from '../venture-error.js';
import { inOneTransaction } from './one-transaction.js';
import { TractionStore } from '../traction-store.js';
import { IssueStore } from '../issue-store.js';
import { ScorecardStore } from '../scorecard-store.js';
import { words } from '../vision-content.js';

export const MAX_CHANGES = 25;
export const KINDS = ['goal', 'rock', 'task', 'todo', 'issue', 'measurable'] as const;
export type ChangeKind = (typeof KINDS)[number];

/** One proposed change as stored: the kind, an optional name later changes can point at, and the fields for the store. */
export interface ProposedChange { kind: ChangeKind; ref?: string; fields: Record<string, unknown> }
/** What the card shows for a change. */
export interface ChangeView { kind: ChangeKind; title: string; detail: string }
export interface VentureProposal {
  id: string; nodeId: string; business: string; summary: string; changes: ChangeView[]; createdAt: string; expiresAt: string;
}

/** The slice of the assistant's reach that a tool may use: it can propose and nothing more. */
export interface VentureProposer {
  propose(conversationId: string, nodeId: string, summary: unknown, changes: unknown): Promise<{ id: string; changes: number; business: string }>;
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
};
const REF = /^[A-Za-z0-9_-]{1,40}$/;

/** The changes as the assistant sent them, kept to the fields each kind takes. Each store checks the values themselves. */
export function readChanges(input: unknown): ProposedChange[] {
  if (!Array.isArray(input) || input.length === 0) throw new VentureError('Give at least one change');
  if (input.length > MAX_CHANGES) throw new VentureError(`Propose at most ${MAX_CHANGES} changes at a time`);
  const refs = new Set<string>();
  return input.map((raw: unknown, i) => {
    if (!isObj(raw)) throw new VentureError(`Change ${i + 1} must be an object`);
    const kind = raw['kind'];
    if (typeof kind !== 'string' || !(KINDS as readonly string[]).includes(kind)) throw new VentureError(`Change ${i + 1}: kind must be one of ${KINDS.join(', ')}`);
    const k = kind as ChangeKind;
    const fields = Object.fromEntries(FIELDS[k].flatMap(f => (raw[f] !== undefined && raw[f] !== null ? [[f, raw[f]]] : [])));
    const change: ProposedChange = { kind: k, fields };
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
}

/** The fields of a change without the ones that point at another item: those are resolved separately. */
const without = (f: Record<string, unknown>, drop: readonly string[]): Record<string, unknown> =>
  Object.fromEntries(Object.entries(f).filter(([k]) => !drop.includes(k)));

const text = (v: unknown): string => (typeof v === 'string' ? v : '');

/** A short line for the card: where a change goes and what it asks. */
export function describe(c: ProposedChange): ChangeView {
  const f = c.fields;
  switch (c.kind) {
    case 'goal': return { kind: c.kind, title: text(f['title']), detail: `${text(f['owner'])}, by ${text(f['targetDate'])}` };
    case 'rock': return { kind: c.kind, title: text(f['title']), detail: `${text(f['owner'])}, quarter from ${text(f['quarterStart'])}${f['goalRef'] !== undefined || f['goalId'] !== undefined ? ', under a goal' : ''}` };
    case 'task': return { kind: c.kind, title: text(f['title']), detail: `${text(f['owner'])}${f['dueOn'] !== undefined ? `, due ${text(f['dueOn'])}` : ''}, under a ${f['rockId'] !== undefined || f['rockRef'] !== undefined ? 'rock' : 'goal'}` };
    case 'todo': return { kind: c.kind, title: text(f['title']), detail: `${text(f['owner'])}${f['dueOn'] !== undefined ? `, due ${text(f['dueOn'])}` : ', due in a week'}` };
    case 'issue': return { kind: c.kind, title: text(f['title']), detail: text(f['horizon']).replace('_', ' ') };
    case 'measurable': return { kind: c.kind, title: text(f['name']), detail: `${text(f['unit'])}, typed in weekly` };
  }
}

interface Row { id: string; node_id: string; business: string; summary: string; changes: ProposedChange[]; created_at: Date; expires_at: Date }

export class VentureProposalStore {
  constructor(
    private readonly pool: DbPool,
    private readonly tasks: Tasks,
    private readonly logger: Logger,
    private readonly timezone = 'UTC',
  ) {}

  /** The assistant's call: record the changes for the owner to look at, replacing any still waiting in this chat. Changes nothing else. */
  async propose(conversationId: string, nodeId: string, summary: unknown, input: unknown): Promise<{ id: string; changes: number; business: string }> {
    if (!isUuid(nodeId)) throw new VentureError('A business id is required');
    const changes = readChanges(input);
    const note = words(summary, 'The summary', 500);
    // Try every change now: a card is only shown for what can be applied. Nothing is kept.
    await this.run(nodeId, changes, 'rollback');
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`UPDATE venture_proposals SET status = 'replaced', decided_at = now() WHERE conversation_id = $1 AND status = 'pending'`, [conversationId]);
      const made = await client.query<{ id: string }>(
        'INSERT INTO venture_proposals (conversation_id, node_id, summary, changes) VALUES ($1, $2, $3, $4) RETURNING id', [conversationId, nodeId, note, JSON.stringify(changes)]);
      await client.query('COMMIT');
      const business = await this.pool.query<{ name: string }>('SELECT name FROM venture_nodes WHERE id = $1', [nodeId]);
      return { id: made.rows[0]!.id, changes: changes.length, business: business.rows[0]?.name ?? '' };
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
      `SELECT p.id, p.node_id, n.name AS business, p.summary, p.changes, p.created_at, p.expires_at
       FROM venture_proposals p JOIN venture_nodes n ON n.id = p.node_id
       WHERE p.conversation_id = $1 AND p.status = 'pending' AND p.expires_at > now()`, [conversationId]);
    const r = rows[0];
    return r ? {
      id: r.id, nodeId: r.node_id, business: r.business, summary: r.summary, changes: r.changes.map(describe),
      createdAt: r.created_at.toISOString(), expiresAt: r.expires_at.toISOString(),
    } : null;
  }

  async discard(id: string, conversationId: string): Promise<void> {
    const done = await this.pool.query(
      `UPDATE venture_proposals SET status = 'discarded', decided_at = now() WHERE id = $1 AND conversation_id = $2 AND status = 'pending'`, [id, conversationId]);
    if (!done.rowCount) throw new VentureError('That proposal is no longer waiting', 'conflict');
  }

  /** The owner's approval: every change, or none. */
  async apply(id: string, conversationId: string): Promise<{ applied: number; business: string }> {
    const claimed = await this.pool.query<Row>(
      `SELECT p.id, p.node_id, n.name AS business, p.summary, p.changes, p.created_at, p.expires_at
       FROM venture_proposals p JOIN venture_nodes n ON n.id = p.node_id
       WHERE p.id = $1 AND p.conversation_id = $2 AND p.status = 'pending' AND p.expires_at > now()`, [id, conversationId]);
    const found = claimed.rows[0];
    if (!found) throw new VentureError('That proposal is no longer waiting', 'conflict');
    let announced: Announced[];
    try {
      announced = await inOneTransaction(this.pool, async (shared) => {
        // Taken inside the transaction, so two presses of Apply cannot both go through.
        const taken = await shared.query(
          `UPDATE venture_proposals SET status = 'applied', decided_at = now() WHERE id = $1 AND status = 'pending' AND expires_at > now()`, [id]);
        if (!taken.rowCount) throw new VentureError('That proposal is no longer waiting', 'conflict');
        return this.make(shared as DbPool, found.node_id, found.changes);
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
    return { applied: found.changes.length, business: found.business };
  }

  private async run(nodeId: string, changes: ProposedChange[], outcome: 'commit' | 'rollback'): Promise<void> {
    await inOneTransaction(this.pool, shared => this.make(shared as DbPool, nodeId, changes), outcome);
  }

  /** Makes each change through the owner's own stores, on one connection. Returns the tasks made, to announce once kept. */
  private async make(pool: DbPool, nodeId: string, changes: ProposedChange[]): Promise<Announced[]> {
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
    for (const change of changes) {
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
          await issues.create(nodeId, { ...f, raisedBy: 'curia' });
          break;
        case 'measurable':
          await scorecard.createMeasurable(nodeId, f);
          break;
      }
    }
    return announced;
  }
}
