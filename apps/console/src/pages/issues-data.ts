// Data access for a business's issues list: the owner-only routes in src/channels/http/routes/ventures-issues.ts (ADR-088).
// Pages never fetch directly. Everything here is text the owner wrote: React renders it as plain text, never as HTML.
import { apiFetch } from '../api.js';
import { ventureCaller, type VentureLoad, type VentureNode } from './venture-data.js';
import type { Person, PlanTask, TaskInput } from './traction-data.js';

type Fetcher = (path: string, init?: RequestInit) => Promise<Response>;

export type IssueHorizon = 'short_term' | 'long_term';
export const HORIZON_LABEL: Record<IssueHorizon, string> = { short_term: 'Short-term', long_term: 'Long-term' };
export type IssueStatus = 'open' | 'solved' | 'dropped';
export const ISSUE_STATUS_LABEL: Record<IssueStatus, string> = { open: 'Open', solved: 'Solved', dropped: 'Dropped' };

export interface Issue {
  id: string; nodeId: string; horizon: IssueHorizon; title: string; detail: string; rootCause: string; discussion: string; solution: string;
  rank: number; status: IssueStatus; raisedBy: Person; source: 'manual' | 'scorecard' | 'rock' | 'meeting' | 'import'; sourceRef: string | null;
  solvedAt: string | null; createdAt: string;
  /** To-dos made from this issue that are not finished or put away. */
  todos: PlanTask[];
}

export interface IssueInput {
  title?: string; horizon?: IssueHorizon; detail?: string; rootCause?: string; discussion?: string; solution?: string; status?: IssueStatus; raisedBy?: Person;
}

export function createIssuesClient(f: Fetcher = apiFetch) {
  const { call, load } = ventureCaller(f);
  const node = (id: string) => `/api/ventures/nodes/${encodeURIComponent(id)}`;
  const issue = (id: string) => `/api/ventures/issues/${encodeURIComponent(id)}`;

  return {
    loadIssues: (id: string) => load<{ issues: Issue[]; nodes: VentureNode[] }>('the issues', async () => {
      const [issues, nodes] = await Promise.all([
        call<{ issues: Issue[] }>(`${node(id)}/issues`),
        call<{ nodes: VentureNode[] }>('/api/ventures/nodes?includeArchived=1'),
      ]);
      return { issues: issues.issues, nodes: nodes.nodes };
    }),
    async createIssue(nodeId: string, input: IssueInput): Promise<Issue> {
      return (await call<{ issue: Issue }>(`${node(nodeId)}/issues`, 'POST', input)).issue;
    },
    async updateIssue(issueId: string, patch: IssueInput): Promise<Issue> {
      return (await call<{ issue: Issue }>(issue(issueId), 'PATCH', patch)).issue;
    },
    async moveIssue(issueId: string, direction: 'up' | 'down'): Promise<void> {
      await call(`${issue(issueId)}/move`, 'POST', { direction });
    },
    async escalateIssue(issueId: string): Promise<Issue> {
      return (await call<{ issue: Issue }>(`${issue(issueId)}/escalate`, 'POST')).issue;
    },
    async createIssueTodo(issueId: string, input: TaskInput): Promise<PlanTask> {
      return (await call<{ task: PlanTask }>(`${issue(issueId)}/todos`, 'POST', input)).task;
    },
  };
}

export type IssuesClient = ReturnType<typeof createIssuesClient>;
export const issuesClient: IssuesClient = createIssuesClient();
export type { VentureLoad };
