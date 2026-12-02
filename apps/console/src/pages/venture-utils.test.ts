import { describe, it, expect } from 'vitest';
import type { VentureNode } from './venture-data.js';
import { copyVision, emptyVision, moveTargets, pathNames, sameVision, treeRows } from './venture-utils.js';

const node = (id: string, name: string, parentId: string | null = null, over: Partial<VentureNode> = {}): VentureNode => ({
  id, parentId, name, kind: 'business', timezone: null, fiscalYearStartMonth: 1, position: 0, archivedAt: null, visionVersion: null, hasDraft: false, ...over,
});

const nodes = [
  node('holdings', 'Holdings'),
  node('beta', 'Beta', 'holdings', { position: 1 }),
  node('alpha', 'Alpha', 'holdings', { position: 0 }),
  node('deep', 'Deep', 'alpha'),
  node('solo', 'Solo', null, { position: 1 }),
  node('old', 'Old', 'holdings', { position: 2, archivedAt: '2031-01-01T00:00:00Z' }),
  node('old-child', 'Old child', 'old', { archivedAt: '2031-01-01T00:00:00Z' }),
];

describe('treeRows', () => {
  it('lists a parent, then everything under it, each level in position order, with its depth', () => {
    expect(treeRows(nodes, false).map(r => [r.node.id, r.depth])).toEqual([
      ['holdings', 0], ['alpha', 1], ['deep', 2], ['beta', 1], ['solo', 0],
    ]);
  });

  it('adds archived businesses only when asked, and never one without its parent', () => {
    expect(treeRows(nodes, true).map(r => r.node.id)).toEqual(['holdings', 'alpha', 'deep', 'beta', 'old', 'old-child', 'solo']);
    const hidden = nodes.map(n => (n.id === 'holdings' ? { ...n, archivedAt: '2031-01-01T00:00:00Z' } : n));
    expect(treeRows(hidden, false).map(r => r.node.id)).toEqual(['solo']);
  });

  it('shows a business whose parent is missing at the top rather than losing it, and survives a loop', () => {
    expect(treeRows([node('x', 'X', 'gone')], false).map(r => [r.node.id, r.depth])).toEqual([['x', 0]]);
    expect(() => treeRows([node('a', 'A', 'b'), node('b', 'B', 'a')], false)).not.toThrow();
  });
});

describe('pathNames', () => {
  it('names the businesses from the top down', () => {
    expect(pathNames(nodes, 'deep')).toEqual(['Holdings', 'Alpha', 'Deep']);
    expect(pathNames(nodes, 'nope')).toEqual([]);
  });
});

describe('moveTargets', () => {
  it('leaves out the business, everything below it, and archived ones', () => {
    expect(moveTargets(nodes, 'alpha').map(n => n.id).sort()).toEqual(['beta', 'holdings', 'solo']);
    expect(moveTargets(nodes, 'solo').map(n => n.id)).not.toContain('old');
  });
});

describe('vision helpers', () => {
  it('copies a vision so editing the copy leaves the original alone, and tells when they differ', () => {
    const a = emptyVision();
    const b = copyVision(a);
    expect(sameVision(a, b)).toBe(true);
    b.coreFocus.purpose = 'changed';
    expect(a.coreFocus.purpose).toBe('');
    expect(sameVision(a, b)).toBe(false);
  });
});
