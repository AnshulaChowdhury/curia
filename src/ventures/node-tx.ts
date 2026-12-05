// node-tx.ts — run a change to one business's records in a transaction that holds the business's row, so changes to one
// business queue up and none lands on an archived one. Shared by the stores that write a business's plan.

import type { DbPool } from '../db/connection.js';
import { VentureError } from './venture-error.js';

export interface LockedNode { id: string; name: string; kind: string; fiscal_year_start_month: number; timezone: string | null; archived_at: Date | null }

/** The parts of a business's plan a personal project does not keep (ADR-098). */
export type BusinessPart = 'vision' | 'goals' | 'rocks' | 'meetings' | 'pro forma';
const PLAN_WORDS: Record<BusinessPart, string> = { vision: 'a vision', goals: 'goals', rocks: 'rocks', meetings: 'meetings', 'pro forma': 'a pro forma' };

/** Refuses a part of the plan a personal project does not keep. It keeps a scorecard, issues, to-dos and files. */
export function refusePersonal(kind: string, part: BusinessPart | undefined): void {
  if (part && kind === 'personal') {
    throw new VentureError(`A personal project has no ${part}: it keeps a scorecard, issues, to-dos and files. Change it to a business to plan ${PLAN_WORDS[part]}.`);
  }
}

/** `part`, when given, is the part of a business's plan the change is to; a personal project refuses it. */
export async function inLiveNode<T>(
  pool: DbPool, nodeId: string, work: (client: Pick<DbPool, 'query'>, node: LockedNode) => Promise<T>, part?: BusinessPart,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const locked = await client.query<LockedNode>(
      'SELECT id, name, kind, fiscal_year_start_month, timezone, archived_at FROM venture_nodes WHERE id = $1 FOR UPDATE', [nodeId]);
    const node = locked.rows[0];
    if (!node) throw new VentureError('No such business', 'not_found');
    if (node.archived_at) throw new VentureError('Restore the business before changing its plan', 'conflict');
    refusePersonal(node.kind, part);
    const done = await work(client, node);
    await client.query('COMMIT');
    return done;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
