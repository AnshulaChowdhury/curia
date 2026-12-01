// rules.ts — the categorisation rules: one YAML document that says which category a merchant's transactions belong to.
//
//   rules:
//     - match: { payee: "invented grocer", direction: out }   # this merchant, money out
//       category: Groceries
//     - match: { contains: "pharmacy" }                       # any merchant with this word, either direction
//       category: Health
//
// A rule for the exact merchant beats a `contains` rule; among each, one naming the direction beats one that does not,
// then the earlier one. Merchants are compared as `merchantKey` writes them. Curia adds `payee` rules itself when the
// owner approves a category. Pure functions: no database. Bank text is data and is never logged here.

import * as yaml from 'js-yaml';

export const MAX_RULES_BYTES = 256 * 1024;

export type Direction = 'in' | 'out';

export interface Rule {
  payee?: string;
  contains?: string;
  direction?: Direction;
  /** A category's name, matched ignoring case. */
  category: string;
}

/** The document does not read as rules. The message is safe to show the owner. */
export class RulesError extends Error {}

type Doc = Record<string, unknown> & { rules?: unknown[] };

/**
 * A merchant's name as rules compare it: lower case, without store numbers, reference codes and punctuation, which
 * change from one purchase to the next.
 */
export function merchantKey(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/[#*_|]+/g, ' ').split(/\s+/)
    // A bare number, or a code with three or more digits. "7-eleven" stays.
    .filter(word => !/^[\d\-/:.,]+$/.test(word) && (word.match(/\d/g)?.length ?? 0) < 3)
    .join(' ').replace(/[^\p{L}\p{N}&' .-]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
}

/** Descriptions that say how money moved, not what for: a category approved once should not be assumed again. */
const GENERIC = /\b(e-?transfer|interac|transfer|tfr|cheque|check|withdrawal|atm|abm|cash|deposit|payment|bill pay|pre-?authorized)\b/;
export const isGenericMerchant = (key: string): boolean => key === '' || GENERIC.test(key);
/** Whether bank text reads as money moving, which is one sign of a transfer. */
export const mentionsMovingMoney = (text: string): boolean => GENERIC.test(text.toLowerCase());

export const directionOf = (amountCents: number): Direction => (amountCents < 0 ? 'out' : 'in');

const isMap = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function readDocument(source: string): Doc {
  // The parser refuses a document with nothing in it; here that is simply no rules.
  if (source.split('\n').every(line => /^\s*(#.*)?$/.test(line))) return {};
  let loaded: unknown;
  try {
    loaded = yaml.load(source);
  } catch (err) {
    // Only the parser's own short reason is shown; nothing from the file is quoted.
    throw new RulesError(`The rules are not valid YAML: ${(err as { reason?: string }).reason ?? 'syntax error'}`);
  }
  if (loaded === undefined || loaded === null) return {};
  if (!isMap(loaded)) throw new RulesError('The rules must start with "rules:"');
  if (loaded['rules'] !== undefined && loaded['rules'] !== null && !Array.isArray(loaded['rules'])) throw new RulesError('"rules" must be a list');
  return loaded as Doc;
}

function readRule(raw: unknown, index: number): Rule {
  const wrong = (why: string) => new RulesError(`Rule ${index + 1}: ${why}`);
  if (!isMap(raw)) throw wrong('needs "match" and "category"');
  const category = typeof raw['category'] === 'string' ? raw['category'].trim() : '';
  if (!category) throw wrong('needs a "category" name');
  // `match: pharmacy` is short for `match: { contains: pharmacy }`.
  const match = typeof raw['match'] === 'string' ? { contains: raw['match'] } : raw['match'];
  if (!isMap(match)) throw wrong('needs a "match" with "payee" or "contains"');
  const payee = typeof match['payee'] === 'string' ? merchantKey(match['payee']) : '';
  const contains = typeof match['contains'] === 'string' ? merchantKey(match['contains']) : '';
  if (!payee === !contains) throw wrong('"match" needs either "payee" or "contains", with some letters in it');
  const direction = match['direction'];
  if (direction !== undefined && direction !== 'in' && direction !== 'out') throw wrong('"direction" is "in" or "out"');
  return { ...(payee ? { payee } : { contains }), ...(direction ? { direction } : {}), category };
}

/** Every rule in the document, checked. Throws RulesError naming the first thing wrong. */
export function parseRules(source: string): Rule[] {
  return (readDocument(source).rules ?? []).map(readRule);
}

/** The rule that decides a transaction, if any. `key` is its merchant's key. */
export function matchRule(rules: Rule[], key: string, amountCents: number): Rule | undefined {
  if (!key) return undefined;
  const direction = directionOf(amountCents);
  const here = rules.filter(r => r.direction === undefined || r.direction === direction);
  const prefer = (found: Rule[]) => found.find(r => r.direction !== undefined) ?? found[0];
  return prefer(here.filter(r => r.payee === key)) ?? prefer(here.filter(r => r.contains !== undefined && key.includes(r.contains)));
}

/** How a stored transaction records the rule that categorised it. */
export const ruleLabel = (r: Rule): string =>
  `${r.payee !== undefined ? `payee: ${r.payee}` : `contains: ${r.contains}`}${r.direction ? ` (${r.direction})` : ''}`.slice(0, 200);

const write = (doc: Doc): string => yaml.dump(doc, { lineWidth: 120, noRefs: true });

/**
 * The document with this merchant and direction set to a category, replacing the exact rule for them if there is one.
 * The document is written afresh, so comments in it are not kept.
 */
export function withPayeeRule(source: string, payee: string, direction: Direction, category: string): string {
  const doc = readDocument(source);
  const list = [...(doc.rules ?? [])];
  const at = list.findIndex((raw, i) => { const r = readRule(raw, i); return r.payee === payee && r.direction === direction; });
  const rule = { match: { payee, direction }, category };
  if (at >= 0) list[at] = rule;
  else list.push(rule);
  return write({ ...doc, rules: list });
}

/** Which merchants a rule is about: what identifies it. */
export interface RuleMatch { payee?: string; contains?: string; direction?: Direction }

export const sameMatch = (a: RuleMatch, b: RuleMatch): boolean => a.payee === b.payee && a.contains === b.contains && a.direction === b.direction;

/**
 * The document with each change made: the rule for that match names the category (added if there is none), or is removed
 * when the category is null. A match written twice becomes one rule.
 */
export function withRuleChanges(source: string, changes: Array<{ match: RuleMatch; category: string | null }>): string {
  const doc = readDocument(source);
  let list = [...(doc.rules ?? [])];
  for (const change of changes) {
    const matching = list.map((raw, i) => sameMatch(readRule(raw, i), change.match));
    const at = matching.indexOf(true);
    list = list.filter((_, i) => !matching[i]);
    if (change.category !== null) list.splice(at < 0 ? list.length : at, 0, { match: change.match, category: change.category });
  }
  return write({ ...doc, rules: list });
}

/** The document with a renamed category's rules following it; null when no rule names it. */
export function withCategoryRenamed(source: string, from: string, to: string): string | null {
  const doc = readDocument(source);
  let changed = false;
  const rules = (doc.rules ?? []).map(raw => {
    if (!isMap(raw) || typeof raw['category'] !== 'string' || raw['category'].trim().toLowerCase() !== from.toLowerCase()) return raw;
    changed = true;
    return { ...raw, category: to };
  });
  return changed ? write({ ...doc, rules }) : null;
}
