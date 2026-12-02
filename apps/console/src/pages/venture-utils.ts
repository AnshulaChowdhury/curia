// Small pure helpers for the Projects pages, kept apart from the components so they can be tested on their own.
import type { CoreValue, VentureNode, VisionContent } from './venture-data.js';

export interface TreeRow { node: VentureNode; depth: number }

/**
 * The businesses in tree order (a parent, then everything under it), each with its depth. Archived ones are left out
 * unless asked for; one under an archived parent is left out with it, so nothing appears without its parent.
 */
export function treeRows(nodes: VentureNode[], showArchived: boolean): TreeRow[] {
  const byParent = new Map<string | null, VentureNode[]>();
  const ids = new Set(nodes.map(n => n.id));
  for (const n of nodes) {
    // A node whose parent is not in the list is shown at the top rather than lost.
    const key = n.parentId !== null && ids.has(n.parentId) ? n.parentId : null;
    byParent.set(key, [...(byParent.get(key) ?? []), n]);
  }
  const rows: TreeRow[] = [];
  const walk = (parent: string | null, depth: number, seen: Set<string>) => {
    for (const n of (byParent.get(parent) ?? []).sort((a, b) => a.position - b.position || a.name.localeCompare(b.name))) {
      if (seen.has(n.id) || (!showArchived && n.archivedAt !== null)) continue;
      rows.push({ node: n, depth });
      walk(n.id, depth + 1, new Set([...seen, n.id]));
    }
  };
  walk(null, 0, new Set());
  return rows;
}

/** The names from the top down to this business, for a heading: "Holdings / Alpha". */
export function pathNames(nodes: VentureNode[], id: string): string[] {
  const byId = new Map(nodes.map(n => [n.id, n]));
  const names: string[] = [];
  for (let at = byId.get(id), guard = 0; at && guard < 10; at = at.parentId ? byId.get(at.parentId) : undefined, guard += 1) names.unshift(at.name);
  return names;
}

/** The businesses a business could be moved under: not itself, nothing below it, and not archived. */
export function moveTargets(nodes: VentureNode[], id: string): VentureNode[] {
  const below = new Set<string>([id]);
  for (let grew = true; grew;) {
    grew = false;
    for (const n of nodes) if (n.parentId !== null && below.has(n.parentId) && !below.has(n.id)) { below.add(n.id); grew = true; }
  }
  return nodes.filter(n => !below.has(n.id) && n.archivedAt === null);
}

/** A form's starting point: a copy, so editing it never changes what the server last sent. */
export const copyVision = (v: VisionContent): VisionContent => JSON.parse(JSON.stringify(v)) as VisionContent;

export const blankValue = (): CoreValue => ({ id: '', name: '', description: '' });

/** A vision with nothing written, in the shape the server stores. */
export function emptyVision(): VisionContent {
  const horizon = { byDate: '', revenue: '', profit: '', measurables: '' };
  return {
    coreValues: [],
    coreFocus: { purpose: '', niche: '' },
    tenYearTarget: { target: '', byDate: '' },
    marketing: { targetMarket: '', uniques: [], provenProcess: '', guarantee: '' },
    threeYear: { ...horizon, picture: [] },
    oneYear: { ...horizon },
  };
}

/** Both are plain data, so comparing their JSON is enough to say whether the form holds unsaved changes. */
export const sameVision = (a: VisionContent, b: VisionContent): boolean => JSON.stringify(a) === JSON.stringify(b);

export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export function dayLabel(iso: string | null): string {
  if (!iso) return '';
  return new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}
