// @vitest-environment happy-dom
// The Categories tab used as a person uses it: editing under the category's row, adding, and closing one.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Categories, type CategoriesClient } from './BudgetCategoriesPage.js';
import type { CompanyClient } from './CompanyExpenseSettings.js';
import type { BudgetCategory } from './budget-utils.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const category = (id: string, name: string, over: Partial<BudgetCategory> = {}): BudgetCategory => ({
  id, name, kind: 'expense', monthlyCents: 10000, rollover: false, archived: false, transactionCount: 0, labelId: null, ...over,
});

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ''; });

async function show(over: Partial<CategoriesClient> = {}) {
  const client: CategoriesClient = {
    loadCategories: vi.fn(async () => ({ state: 'ok' as const, data: { categories: [category('g', 'Groceries'), category('r', 'Rent')], labels: [] } })),
    saveCategory: vi.fn(async () => {}),
    setCategoryLabel: vi.fn(async () => {}),
    archiveCategory: vi.fn(async () => {}),
    deleteCategory: vi.fn(async () => {}),
    savingsAccounts: vi.fn(async () => []),
    setSavingsAccount: vi.fn(async () => {}),
    ...over,
  };
  const company: CompanyClient = {
    categories: vi.fn(async () => []),
    lists: vi.fn(async () => ({ connected: false, message: '', locations: [], classes: [], expenseAccounts: [], taxCodes: [], vendors: [] })),
    saveCategory: vi.fn(async () => {}),
    removeCategory: vi.fn(async () => {}),
  };
  const host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => { root!.render(<Categories client={client} companyClient={company} />); });
  const button = (label: string) => [...host.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') ?? b.textContent) === label)!;
  const click = async (label: string) => { await act(async () => { button(label).click(); }); };
  const editForm = (name: string) => host.querySelector<HTMLFormElement>(`form[aria-label="Edit ${name}"]`);
  const nameBox = (form: Element) => form.querySelector<HTMLInputElement>('input[type="text"]')!;
  const type = (box: HTMLInputElement, value: string) => act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(box, value);
    box.dispatchEvent(new Event('input', { bubbles: true }));
  });
  return { host, client, button, click, editForm, nameBox, type };
}

describe('Categories tab', () => {
  it('opens the edit form in the row under the category, with the cursor in the name', async () => {
    const { host, button, click, editForm, nameBox } = await show();
    expect(editForm('Groceries')).toBeNull();
    await click('Edit Groceries');
    const form = editForm('Groceries')!;
    const rows = [...host.querySelectorAll('tbody tr')];
    expect(rows.indexOf(form.closest('tr')!)).toBe(1);
    expect(rows[0]!.textContent).toContain('Groceries');
    expect(rows[2]!.textContent).toContain('Rent');
    expect(nameBox(form).value).toBe('Groceries');
    expect(document.activeElement).toBe(nameBox(form));
    expect(button('Edit Groceries').getAttribute('aria-expanded')).toBe('true');
  });

  it('saves the category being edited and closes its form, leaving the form for adding alone', async () => {
    const { host, client, click, editForm, nameBox, type } = await show();
    const add = host.querySelector('form[aria-label="Add a category"]')!;
    type(nameBox(add), 'Half typed');
    await click('Edit Rent');
    type(nameBox(editForm('Rent')!), 'Mortgage');
    await click('Save changes');
    expect(client.saveCategory).toHaveBeenCalledWith(expect.objectContaining({ id: 'r', name: 'Mortgage', monthlyCents: 10000 }));
    expect(editForm('Rent')).toBeNull();
    expect(host.querySelector('.bud-notice')!.textContent).toBe('Saved Mortgage.');
    expect(nameBox(add).value).toBe('Half typed');
  });

  it('keeps the form open and says why under the row when saving fails', async () => {
    const { click, editForm } = await show({ saveCategory: vi.fn(async () => { throw new Error('The server said no.'); }) });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await click('Edit Rent');
    await click('Save changes');
    expect(editForm('Rent')!.textContent).toContain('Could not save the category. The server said no.');
  });

  it('closes without saving on Cancel, Escape or Edit again, and edits one at a time', async () => {
    const { client, click, editForm, nameBox } = await show();
    await click('Edit Rent');
    await click('Cancel');
    expect(editForm('Rent')).toBeNull();
    await click('Edit Rent');
    act(() => { nameBox(editForm('Rent')!).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    expect(editForm('Rent')).toBeNull();
    await click('Edit Rent');
    await click('Edit Groceries');
    expect(editForm('Rent')).toBeNull();
    expect(editForm('Groceries')).not.toBeNull();
    await click('Edit Groceries');
    expect(editForm('Groceries')).toBeNull();
    expect(client.saveCategory).not.toHaveBeenCalled();
  });

  it('adds a category and empties the form', async () => {
    const { host, client, click, nameBox, type } = await show();
    const add = host.querySelector('form[aria-label="Add a category"]')!;
    type(nameBox(add), 'Utilities');
    await click('Add category');
    expect(client.saveCategory).toHaveBeenCalledWith(expect.objectContaining({ id: null, name: 'Utilities' }));
    expect(nameBox(add).value).toBe('');
  });

  it('deletes a category only after confirming', async () => {
    const { client, click, host } = await show();
    await click('Delete Rent');
    expect(client.deleteCategory).not.toHaveBeenCalled();
    await click('Delete');
    expect(client.deleteCategory).toHaveBeenCalledWith('r');
    expect(host.querySelector('.bud-notice')!.textContent).toBe('Deleted Rent.');
  });

  it('narrows the list by name or type, keeps the category being edited, and says when nothing matches', async () => {
    const { host, click, type, editForm } = await show();
    const box = host.querySelector<HTMLInputElement>('input[type="search"]')!;
    const names = () => [...host.querySelectorAll('td.bud-name')].map(td => td.textContent);
    type(box, 'gro');
    expect(names()).toEqual(['Groceries']);
    type(box, 'expense');
    expect(names()).toEqual(['Groceries', 'Rent']);
    await click('Edit Rent');
    type(box, 'gro');
    expect(names()).toEqual(['Groceries', 'Rent']);
    expect(editForm('Rent')).not.toBeNull();
    await click('Cancel');
    type(box, 'zzz');
    expect(host.textContent).toContain('No categories match');
  });
});
