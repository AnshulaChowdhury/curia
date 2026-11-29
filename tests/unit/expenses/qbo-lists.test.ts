import { describe, it, expect, vi } from 'vitest';
import { ExpenseQboLists } from '../../../src/expenses/qbo-lists.js';
import { QboAuthError } from '../../../src/quickbooks/qbo-connection.js';
import type { Logger } from '../../../src/logger.js';

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as unknown as Logger;

const DATA: Record<string, object[]> = {
  Department: [{ Id: '2', Name: 'South', FullyQualifiedName: 'Shops:South' }, { Id: '3', Name: 'Old', Active: false }],
  Class: [{ Id: '4', Name: 'Operations' }],
  Account: [
    { Id: '10', Name: 'Supplies', AccountType: 'Expense' }, { Id: '11', Name: 'Chequing', AccountType: 'Bank' },
    { Id: '12', Name: 'Visa', AccountType: 'Credit Card' }, { Id: '13', Name: 'Payable', AccountType: 'Accounts Payable' },
    { Id: '14', Name: 'Equipment', AccountType: 'Fixed Asset' },
  ],
  TaxCode: [{ Id: '5', Name: 'Sales tax' }],
  Vendor: [{ Id: '7', DisplayName: 'Invented Person' }],
};

const connection = () => ({
  api: vi.fn(async (_method: string, _path: string, params?: Record<string, string>) => {
    const entity = /from (\w+)/.exec(params!['query']!)![1]!;
    return { QueryResponse: { [entity]: DATA[entity] } };
  }),
});

describe('QuickBooks lists for expense reports', () => {
  it('only reads, leaves out money accounts and inactive entries, and keeps the answer briefly', async () => {
    const qbo = connection();
    let now = 0;
    const lists = new ExpenseQboLists(qbo, logger, () => now);
    const got = await lists.lists();
    expect(got).toMatchObject({ connected: true, message: null });
    expect(got.locations).toEqual([{ id: '2', name: 'Shops:South' }]);
    expect(got.expenseAccounts.map(a => a.name)).toEqual(['Equipment', 'Supplies']);
    expect(got.vendors).toEqual([{ id: '7', name: 'Invented Person' }]);
    expect(got.paymentAccounts).toEqual([{ id: '11', name: 'Chequing', card: false }, { id: '12', name: 'Visa', card: true }]);
    expect(qbo.api.mock.calls.every(c => c[0] === 'GET' && c[1] === 'query')).toBe(true);
    await lists.lists();
    expect(qbo.api).toHaveBeenCalledTimes(5);
    now = 61_000;
    await lists.lists();
    expect(qbo.api).toHaveBeenCalledTimes(10);
  });

  it('accepts a choice only from the live list', async () => {
    const lists = new ExpenseQboLists(connection(), logger);
    expect(await lists.pick('classes', '4')).toEqual({ id: '4', name: 'Operations' });
    expect(await lists.pick('classes', null)).toBeNull();
    expect(await lists.pick('classes', undefined)).toBeUndefined();
    await expect(lists.pick('locations', '3')).rejects.toMatchObject({ kind: 'invalid' });
    await expect(lists.pick('vendors', 42)).rejects.toMatchObject({ kind: 'invalid' });
  });

  it('says why when QuickBooks cannot be read, and still lets a choice be cleared', async () => {
    const away = new ExpenseQboLists({ api: vi.fn().mockRejectedValue(new QboAuthError('QuickBooks is not connected')) }, logger);
    expect(await away.lists()).toMatchObject({ connected: false, message: 'QuickBooks is not connected', vendors: [] });
    expect(await away.pick('vendors', null)).toBeNull();
    await expect(away.pick('vendors', '7')).rejects.toMatchObject({ kind: 'conflict' });
    const broken = new ExpenseQboLists({ api: vi.fn().mockRejectedValue(new Error('boom')) }, logger);
    expect((await broken.lists()).message).toContain('could not be read');
  });
});
