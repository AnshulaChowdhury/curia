// Data access for a business's goals, rocks, tasks and to-dos: the owner-only routes in
// src/channels/http/routes/ventures-traction.ts (ADR-087). Pages never fetch directly.
//
// Everything here is text the owner wrote: React renders it as plain text, never as HTML.
import { apiFetch } from '../api.js';
import { ventureCaller, type VentureLoad, type VentureNode } from './venture-data.js';

type Fetcher = (path: string, init?: RequestInit) => Promise<Response>;

export type Person = 'owner' | 'curia';
export const PERSON_LABEL: Record<Person, string> = { owner: 'Me', curia: 'Curia' };

export type GoalStatus = 'open' | 'done' | 'missed' | 'dropped';
export const GOAL_STATUS_LABEL: Record<GoalStatus, string> = { open: 'Open', done: 'Done', missed: 'Missed', dropped: 'Dropped' };

export type RockStatus = 'on_track' | 'off_track' | 'done' | 'not_done' | 'dropped';
export const ROCK_STATUS_LABEL: Record<RockStatus, string> = { on_track: 'On track', off_track: 'Off track', done: 'Done', not_done: 'Not done', dropped: 'Dropped' };

export interface Goal { id: string; nodeId: string; title: string; doneDefinition: string; owner: Person; targetDate: string; status: GoalStatus; position: number }
export interface Rock {
  id: string; nodeId: string; goalId: string | null; title: string; doneDefinition: string; owner: Person; isCompanyRock: boolean;
  quarterStart: string; dueOn: string; status: RockStatus; carriedFromId: string | null; position: number;
}
export type PlanTaskKind = 'rock_task' | 'goal_task' | 'todo';
export interface PlanTask {
  taskId: string; nodeId: string; kind: PlanTaskKind; rockId: string | null; goalId: string | null;
  /** The issue a to-do came from, if any. */
  issueId: string | null; title: string; description: string;
  owner: Person; status: string; dueOn: string | null; createdAt: string; updatedAt: string;
}
export interface BelowRock { nodeId: string; nodeName: string; rock: Rock }
export interface Traction {
  node: { id: string; name: string; fiscalYearStartMonth: number; timezone: string | null };
  quarter: { start: string; end: string };
  goals: Goal[]; rocks: Rock[]; tasks: PlanTask[]; below: BelowRock[];
}

export interface GoalInput { title?: string; doneDefinition?: string; owner?: Person; targetDate?: string; status?: GoalStatus }
export interface RockInput {
  title?: string; doneDefinition?: string; owner?: Person; isCompanyRock?: boolean; goalId?: string | null; quarterStart?: string; dueOn?: string; status?: RockStatus;
}
export interface TaskInput { title?: string; description?: string; owner?: Person; dueOn?: string | null; status?: 'open' | 'in_progress' | 'done' | 'cancelled' }

export function createTractionClient(f: Fetcher = apiFetch) {
  const { call, load } = ventureCaller(f);
  const node = (id: string) => `/api/ventures/nodes/${encodeURIComponent(id)}`;
  const enc = encodeURIComponent;

  return {
    /** The business, its goals, one quarter's rocks and their tasks, and the rocks of the businesses under it. */
    loadTraction: (id: string, quarter?: string) => load<{ traction: Traction; nodes: VentureNode[] }>('the plan', async () => {
      const [traction, nodes] = await Promise.all([
        call<Traction>(`${node(id)}/traction?below=1${quarter ? `&quarter=${enc(quarter)}` : ''}`),
        call<{ nodes: VentureNode[] }>('/api/ventures/nodes?includeArchived=1'),
      ]);
      return { traction, nodes: nodes.nodes };
    }),
    loadTodos: (id: string) => load<{ todos: PlanTask[]; nodes: VentureNode[] }>('the to-dos', async () => {
      const [todos, nodes] = await Promise.all([
        call<{ todos: PlanTask[] }>(`${node(id)}/todos`),
        call<{ nodes: VentureNode[] }>('/api/ventures/nodes?includeArchived=1'),
      ]);
      return { todos: todos.todos, nodes: nodes.nodes };
    }),
    async createGoal(nodeId: string, input: GoalInput): Promise<Goal> {
      return (await call<{ goal: Goal }>(`${node(nodeId)}/goals`, 'POST', input)).goal;
    },
    async updateGoal(goalId: string, patch: GoalInput): Promise<Goal> {
      return (await call<{ goal: Goal }>(`/api/ventures/goals/${enc(goalId)}`, 'PATCH', patch)).goal;
    },
    async createRock(nodeId: string, input: RockInput): Promise<Rock> {
      return (await call<{ rock: Rock }>(`${node(nodeId)}/rocks`, 'POST', input)).rock;
    },
    async updateRock(rockId: string, patch: RockInput): Promise<Rock> {
      return (await call<{ rock: Rock }>(`/api/ventures/rocks/${enc(rockId)}`, 'PATCH', patch)).rock;
    },
    /** Carry a rock on into the next quarter; its tasks not yet done go with it. */
    async carryRock(rockId: string): Promise<{ rock: Rock; movedTasks: number }> {
      return call<{ rock: Rock; movedTasks: number }>(`/api/ventures/rocks/${enc(rockId)}/carry`, 'POST');
    },
    async createRockTask(rockId: string, input: TaskInput): Promise<PlanTask> {
      return (await call<{ task: PlanTask }>(`/api/ventures/rocks/${enc(rockId)}/tasks`, 'POST', input)).task;
    },
    async createGoalTask(goalId: string, input: TaskInput): Promise<PlanTask> {
      return (await call<{ task: PlanTask }>(`/api/ventures/goals/${enc(goalId)}/tasks`, 'POST', input)).task;
    },
    async createTodo(nodeId: string, input: TaskInput): Promise<PlanTask> {
      return (await call<{ task: PlanTask }>(`${node(nodeId)}/todos`, 'POST', input)).task;
    },
    async updateTask(taskId: string, patch: TaskInput): Promise<PlanTask> {
      return (await call<{ task: PlanTask }>(`/api/ventures/tasks/${enc(taskId)}`, 'PATCH', patch)).task;
    },
  };
}

export type TractionClient = ReturnType<typeof createTractionClient>;
export const tractionClient: TractionClient = createTractionClient();
export type { VentureLoad };
