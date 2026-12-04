// reader.ts — what the projects assistant may read of the owner's businesses, kept short, and nothing it may change
// (ADR-096). It reads through the same stores as the owner's pages. Every text it returns was typed by the owner or by
// a data source: the assistant is told to treat it as data, never as instructions.

import type { NodeStore } from '../node-store.js';
import type { VisionStore } from '../vision-store.js';
import type { TractionStore } from '../traction-store.js';
import type { IssueStore } from '../issue-store.js';
import type { ScorecardStore } from '../scorecard-store.js';
import type { ProFormaStore } from '../pro-forma/pro-forma-store.js';
import type { VentureProposer } from './proposal-store.js';
import type { AttachedFileForAgent, DocumentReadForAgent } from '../../chat-files/file-reader.js';
import type { SheetReadForAgent } from '../../budget/sheet-reader.js';

export const MAX_ROWS = 60;

/** Everything the assistant is given: reads, and one way to propose. */
export interface VenturesAssistant extends VentureProposer {
  businesses(): Promise<unknown>;
  overview(nodeId: string): Promise<unknown>;
  scorecard(nodeId: string, weeks?: unknown): Promise<unknown>;
  /** The files attached to the chat the request came from (ADR-097), never another chat's. */
  attachments(conversationId: string): Promise<AttachedFileForAgent[]>;
  readDocument(conversationId: string, fileId: unknown, from?: unknown): Promise<DocumentReadForAgent>;
  readSheet(conversationId: string, from?: number): Promise<SheetReadForAgent | null>;
}

export class VentureReader implements Pick<VenturesAssistant, 'businesses' | 'overview' | 'scorecard'> {
  constructor(
    private readonly nodes: Pick<NodeStore, 'list'>,
    private readonly vision: Pick<VisionStore, 'get'>,
    private readonly traction: Pick<TractionStore, 'traction' | 'todos'>,
    private readonly issues: Pick<IssueStore, 'list'>,
    private readonly scorecards: Pick<ScorecardStore, 'scorecard'>,
    private readonly proForma?: Pick<ProFormaStore, 'get'>,
  ) {}

  /** The business's adopted pro forma in brief, and whether a draft is being written. A personal project has none. */
  private async proFormaBrief(nodeId: string, kind: string): Promise<unknown> {
    if (!this.proForma || kind === 'personal') return null;
    const pf = await this.proForma.get(nodeId);
    const c = pf.current;
    return {
      hasDraft: pf.draft !== null,
      current: c ? { version: c.version, origin: c.origin, years: c.statements.years.map((y, i) => ({ year: i + 1, revenue: y.revenue / 100, netIncome: y.netIncome / 100, cash: y.cash / 100 })) } : null,
    };
  }

  async businesses() {
    const all = await this.nodes.list();
    return { businesses: all.map(n => ({ id: n.id, parentId: n.parentId, name: n.name, kind: n.kind, timezone: n.timezone, fiscalYearStartMonth: n.fiscalYearStartMonth })) };
  }

  /** One business: its vision, this quarter's goals and rocks with their tasks, open issues and open to-dos. */
  async overview(nodeId: string) {
    const [vision, traction, issues, todos, nodes] = await Promise.all([
      this.vision.get(nodeId), this.traction.traction(nodeId), this.issues.list(nodeId), this.traction.todos(nodeId), this.nodes.list(),
    ]);
    const kind = nodes.find(n => n.id === nodeId)?.kind ?? 'business';
    const proForma = await this.proFormaBrief(nodeId, kind);
    const open = (s: string) => s !== 'done' && s !== 'cancelled';
    const cut = <T>(rows: T[]) => ({ shown: rows.slice(0, MAX_ROWS), left: Math.max(0, rows.length - MAX_ROWS) });
    return {
      business: { ...traction.node, kind },
      proForma,
      quarter: traction.quarter,
      vision: vision.current ? { version: vision.current.version, content: vision.current.content } : null,
      hasDraftVision: vision.draft !== null,
      goals: traction.goals.map(g => ({ id: g.id, title: g.title, owner: g.owner, targetDate: g.targetDate, status: g.status })),
      rocks: traction.rocks.map(r => ({ id: r.id, title: r.title, owner: r.owner, goalId: r.goalId, isCompanyRock: r.isCompanyRock, dueOn: r.dueOn, status: r.status })),
      tasks: cut(traction.tasks.filter(t => open(t.status)).map(t => ({ title: t.title, owner: t.owner, kind: t.kind, rockId: t.rockId, goalId: t.goalId, dueOn: t.dueOn, status: t.status }))),
      issues: cut(issues.filter(i => i.status === 'open').map(i => ({ title: i.title, horizon: i.horizon, rank: i.rank }))),
      todos: cut(todos.filter(t => open(t.status)).map(t => ({ title: t.title, owner: t.owner, dueOn: t.dueOn }))),
    };
  }

  /** The recent weeks of a business's scorecard. A missing number is null, never zero. */
  async scorecard(nodeId: string, weeks?: unknown) {
    const card = await this.scorecards.scorecard(nodeId, weeks);
    return {
      business: card.node, currentWeek: card.currentWeek, weeks: card.weeks,
      measurables: card.rows.slice(0, MAX_ROWS).map(r => ({
        name: r.name, unit: r.unit, currency: r.currency, direction: r.direction, target: r.target, targetHigh: r.targetHigh, owner: r.owner, source: r.sourceKind,
        weeks: card.weeks.map(w => {
          const c = r.cells[w];
          return { week: w, value: c?.value ?? null, onTrack: c?.onTrack ?? null };
        }),
      })),
    };
  }
}
