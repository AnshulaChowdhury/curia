// one-transaction.ts — lets the stores that write a business's plan run inside ONE transaction (ADR-096).
//
// Each store opens its own transaction per change (`BEGIN` … `COMMIT` on a client from the pool). To apply a whole
// proposal or none of it, the stores are handed this stand-in for the pool: it checks out a single client, opens the
// outer transaction, and turns each store's own BEGIN, COMMIT and ROLLBACK into a savepoint. The outer transaction is
// committed only when every change has worked, and rolled back otherwise (which is also how a proposal is tried out).

import type { DbPool, DbPoolClient } from '../../db/connection.js';

type Queryable = Pick<DbPool, 'query' | 'connect'>;

export async function inOneTransaction<T>(
  pool: DbPool, work: (shared: Queryable) => Promise<T>, outcome: 'commit' | 'rollback' = 'commit',
): Promise<T> {
  const client = await pool.connect();
  let depth = 0;
  // A store's client: the same connection, with its transaction commands turned into savepoints and release a no-op.
  const inner = new Proxy(client, {
    get(target, prop) {
      if (prop === 'release') return () => undefined;
      if (prop !== 'query') return Reflect.get(target, prop, target) as unknown;
      return (text: unknown, ...rest: unknown[]) => {
        const sql = typeof text === 'string' ? text.trim().toUpperCase() : '';
        const q = target.query.bind(target) as (...a: unknown[]) => Promise<unknown>;
        if (sql === 'BEGIN') { depth += 1; return q(`SAVEPOINT s${depth}`); }
        if (sql === 'COMMIT' || sql === 'ROLLBACK') {
          const name = `s${depth}`;
          depth -= 1;
          return sql === 'COMMIT' ? q(`RELEASE SAVEPOINT ${name}`) : q(`ROLLBACK TO SAVEPOINT ${name}`).then(() => q(`RELEASE SAVEPOINT ${name}`));
        }
        return q(text, ...rest);
      };
    },
  }) as DbPoolClient;
  const shared: Queryable = {
    query: ((...args: unknown[]) => (client.query as (...a: unknown[]) => unknown)(...args)) as Queryable['query'],
    connect: (() => Promise.resolve(inner)) as unknown as Queryable['connect'],
  };
  try {
    await client.query('BEGIN');
    const done = await work(shared);
    await client.query(outcome === 'commit' ? 'COMMIT' : 'ROLLBACK');
    return done;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
