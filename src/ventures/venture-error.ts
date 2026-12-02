// venture-error.ts — what the Projects stores throw when the caller asked for something not allowed: a bad value, a
// missing row, a name already taken or a stale edit. Routes turn the kind into a status code; anything else is a 500.

export type VentureErrorKind = 'invalid' | 'not_found' | 'conflict';

export class VentureError extends Error {
  constructor(message: string, readonly kind: VentureErrorKind = 'invalid') {
    super(message);
    this.name = 'VentureError';
  }
}

/** True for a Postgres unique-index violation, optionally on one named index. */
export function isUniqueViolation(err: unknown, constraint?: string): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const e = err as { code?: unknown; constraint?: unknown };
  return e.code === '23505' && (constraint === undefined || e.constraint === constraint);
}
