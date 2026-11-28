// @vitest-environment happy-dom
// The account labels card used as a person uses it: making, renaming and deleting labels, and giving accounts theirs.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { AccountLabels, type LabelClient } from './AccountLabels.js';
import { createBudgetClient } from './budget-data.js';
import type { LabelledAccount } from './budget-utils.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const accounts: LabelledAccount[] = [
  { source: 'bank', id: null, name: 'Invented Chequing ••1111', labelId: 'j' },
  { source: 'manual', id: 'h1', name: '<i>House</i>', labelId: null },
];
const labels = [{ id: 'j', name: 'Joint', accounts: 1, categories: 2 }];

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ''; });

async function show(over: Partial<LabelClient> = {}) {
  const client: LabelClient = {
    loadAccountLabels: vi.fn(async () => ({ state: 'ok' as const, data: { labels, accounts } })),
    createLabel: vi.fn(async () => {}), renameLabel: vi.fn(async () => {}), deleteLabel: vi.fn(async () => {}), setAccountLabel: vi.fn(async () => {}),
    ...over,
  };
  const host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => { root!.render(<AccountLabels client={client} />); });
  const click = (text: string) => act(async () => {
    [...host.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') ?? b.textContent) === text)!.click();
  });
  const type = (label: string, value: string) => act(async () => {
    const box = host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(box, value);
    box.dispatchEvent(new Event('input', { bubbles: true }));
  });
  return { host, client, click, type };
}

describe('AccountLabels', () => {
  it('lists every account with where it came from and its label, as text', async () => {
    const { host } = await show();
    expect(host.querySelector('i')).toBeNull();
    for (const text of ['Invented Chequing ••1111', 'Connected bank', '<i>House</i>', 'Entered by you', '1 account and 2 categories']) expect(host.textContent).toContain(text);
    expect(host.querySelector<HTMLSelectElement>('select[aria-label="Label of Invented Chequing ••1111"]')!.value).toBe('j');
  });

  it('labels an account and reads the accounts again', async () => {
    const { host, client } = await show();
    const box = host.querySelector<HTMLSelectElement>('select[aria-label="Label of <i>House</i>"]')!;
    await act(async () => { box.value = 'j'; box.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(client.setAccountLabel).toHaveBeenCalledWith(accounts[1], 'j');
    expect(client.loadAccountLabels).toHaveBeenCalledTimes(2);
  });

  it('makes a label, renames one, and deletes only after saying what loses it', async () => {
    const { host, client, click, type } = await show();
    await type('New label', '  Mine ');
    await click('Add label');
    expect(client.createLabel).toHaveBeenCalledWith('Mine');
    await click('Rename Joint');
    await type('New name for Joint', 'Shared');
    await click('Save');
    expect(client.renameLabel).toHaveBeenCalledWith('j', 'Shared');
    await click('Delete Joint');
    expect(client.deleteLabel).not.toHaveBeenCalled();
    expect(host.textContent).toContain('1 account and 2 categories will be left without a label');
    await click('Delete');
    expect(client.deleteLabel).toHaveBeenCalledWith('j');
  });

  it('shows why a change did not save, keeping what was typed', async () => {
    const { host, click, type } = await show({ createLabel: vi.fn(async () => { throw new Error('A label with that name already exists'); }) });
    await type('New label', 'Joint');
    await click('Add label');
    expect(host.querySelector('[role="alert"]')!.textContent).toBe('A label with that name already exists');
    expect(host.querySelector<HTMLInputElement>('input[aria-label="New label"]')!.value).toBe('Joint');
  });
});

describe('budget client, labels', () => {
  it('names a bank or imported account by name and a hand-kept one by id', async () => {
    const seen: string[] = [];
    const client = createBudgetClient(async (path, init) => { seen.push(`${init?.method} ${path} ${String(init?.body ?? '')}`); return new Response('{}'); });
    await client.setAccountLabel(accounts[0]!, null);
    await client.setAccountLabel(accounts[1]!, 'j');
    await client.setCategoryLabel('c1', 'j');
    expect(seen).toEqual([
      'PUT /api/budget/account-labels {"account":"Invented Chequing ••1111","labelId":null}',
      'PUT /api/budget/accounts/h1/label {"labelId":"j"}',
      'PUT /api/budget/categories/c1/label {"labelId":"j"}',
    ]);
  });
});
