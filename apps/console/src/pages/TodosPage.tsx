// One business's weekly to-dos: small jobs for this week, kept apart from the quarter's rocks. Each is due in a week unless
// a day is given. Like every task under a plan, they are worked by hand: nothing in Curia wakes or runs one (ADR-086).
import { useCallback, useEffect, useRef, useState } from 'react';
import { useParams } from '@tanstack/react-router';
import { ProjectsShell, ProjectsGate } from './ProjectsShell.js';
import { TaskList, type Save } from './PlanParts.js';
import { tractionClient, type PlanTask, type TaskInput } from './traction-data.js';
import type { VentureLoad, VentureNode } from './venture-data.js';
import { pathNames } from './venture-utils.js';

export type TodosClient = Pick<typeof tractionClient, 'loadTodos' | 'createTodo' | 'updateTask'>;

interface Loaded { todos: PlanTask[]; nodes: VentureNode[] }
const said = (err: unknown): string => (err instanceof Error ? err.message : 'Something went wrong.');

export function Todos({ nodeId, client = tractionClient }: { nodeId: string; client?: TodosClient }) {
  const [load, setLoad] = useState<VentureLoad<Loaded> | null>(null);
  const [busy, setBusy] = useState(false);
  const asked = useRef(0);

  // Only the latest answer is applied.
  const refresh = useCallback(async () => {
    const mine = ++asked.current;
    const result = await client.loadTodos(nodeId);
    if (asked.current === mine) setLoad(result);
  }, [client, nodeId]);
  useEffect(() => { void refresh(); }, [refresh]);

  const data = load?.state === 'ok' ? load.data : null;
  const archived = data?.nodes.find(n => n.id === nodeId)?.archivedAt != null;
  const known = data?.nodes.some(n => n.id === nodeId) ?? false;

  /** Run a change, then read again. Returns the server's words on a refusal, for the form or row that asked. */
  async function change(work: () => Promise<unknown>): Promise<string | null> {
    setBusy(true);
    try {
      await work();
    } catch (err) {
      setBusy(false);
      return said(err);
    }
    setBusy(false);
    await refresh();
    return null;
  }

  const update: Save<{ taskId: string; patch: TaskInput }> = ({ taskId, patch }) => change(() => client.updateTask(taskId, patch));
  const add: Save<TaskInput> = body => change(() => client.createTodo(nodeId, body));
  const open = data?.todos.filter(t => t.status !== 'done' && t.status !== 'cancelled').length ?? 0;

  return (
    <ProjectsShell active="todos" nodeId={nodeId}>
      <ProjectsGate load={load?.state === 'ok' && !known ? { state: 'error', message: 'No such business.' } : load} />
      {data && known && (
        <section className="dash-card" aria-labelledby="ven-todos-h">
          <div>
            <h2 id="ven-todos-h" className="dash-card-title">{pathNames(data.nodes, nodeId).join(' / ')}: to-dos</h2>
            <p className="bud-hint">
              {open === 0 ? 'Nothing open.' : `${open} open.`} Finished ones stay listed for a month. Nothing here is started for you.
            </p>
          </div>
          {archived && <p className="bud-hint" role="status">This business is archived. Restore it on the Businesses tab to change its to-dos.</p>}
          <TaskList tasks={data.todos} busy={busy || archived} noun="to-do" dueHint="Left blank, it is due in a week." onUpdate={update} onAdd={add} />
        </section>
      )}
    </ProjectsShell>
  );
}

export default function TodosRoute() {
  const { nodeId } = useParams({ from: '/authed/projects/$nodeId/todos' });
  return <Todos nodeId={nodeId} />;
}
