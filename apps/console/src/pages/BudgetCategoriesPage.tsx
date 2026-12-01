// The Categories tab: adding, editing and closing budget categories, with what belongs to each (company expense
// choices, the accounts counting towards savings). Editing opens under the category's own row.

import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { BudgetShell, BudgetGate } from './BudgetShell.js';
import { CategoryForm, type ValidCategory } from './CategoryForm.js';
import { LabelSelect } from './LabelSelect.js';
import { RetireActions } from './RetireActions.js';
import { CompanyRow, CompanyTick, useCompanyExpenses, type CompanyClient } from './CompanyExpenseSettings.js';
import { SavingsRow, useSavingsAccounts, type SavingsClient } from './SavingsAccounts.js';
import { useBudgetChanges, type RetireClient } from './useBudgetChanges.js';
import { budgetClient, type BudgetLoad, type CategoriesData } from './budget-data.js';
import { formatCents, centsToDollarInput, KIND_LABEL, type BudgetCategory } from './budget-utils.js';

export type CategoriesClient = Pick<typeof budgetClient, 'loadCategories' | 'saveCategory' | 'setCategoryLabel'> & RetireClient & SavingsClient;

export function Categories({ client = budgetClient, companyClient }: { client?: CategoriesClient; companyClient?: CompanyClient }) {
  const [load, setLoad] = useState<BudgetLoad<CategoriesData> | null>(null);
  const asked = useRef(0);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [search, setSearch] = useState('');

  // Only the latest answer is applied.
  const refresh = useCallback(async () => {
    const mine = ++asked.current;
    const result = await client.loadCategories();
    if (asked.current === mine) setLoad(result);
  }, [client]);
  useEffect(() => { void refresh(); }, [refresh]);

  const { message, setMessage, save, retire } = useBudgetChanges(refresh, client);
  const company = useCompanyExpenses(save, companyClient);
  const savings = useSavingsAccounts(save, client);

  const data = load?.state === 'ok' ? load.data : null;
  const all: BudgetCategory[] = data?.categories ?? [];
  const categories = all.filter(c => !c.archived);
  const archived = all.filter(c => c.archived);
  // The search matches the name or the type; a category being edited or confirmed stays in view.
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = (c: BudgetCategory) =>
    c.id === editingId || c.id === confirmId ||
    words.every(w => `${c.name} ${KIND_LABEL[c.kind]}`.toLowerCase().includes(w));
  const shown = categories.filter(matches);
  const shownArchived = archived.filter(matches);

  async function saveCategory(id: string | null, value: ValidCategory): Promise<string | null> {
    try {
      await client.saveCategory({ id, ...value });
    } catch (err) {
      console.error('budget save failed', err);
      return `Could not save the category. ${err instanceof Error ? err.message : ''}`;
    }
    setMessage(id ? `Saved ${value.name}.` : `Added ${value.name}.`);
    // Another category's form may have been opened while this one saved.
    setEditingId(open => (open === id ? null : open));
    await refresh();
    return null;
  }

  async function confirmRetire(c: BudgetCategory) {
    await retire(c);
    setConfirmId(null);
    await refresh();
  }

  return (
    <>
      <BudgetGate load={load} />
      {data && (
        <>
          <section className="dash-card" aria-labelledby="bud-form-h">
            <h2 id="bud-form-h" className="dash-card-title">Add a category</h2>
            <CategoryForm categories={categories} submitLabel="Add category" onSave={value => saveCategory(null, value)} />
          </section>

          <section className="dash-card" aria-labelledby="bud-list-h">
            <h2 id="bud-list-h" className="dash-card-title">Categories</h2>
            <p className="bud-hint">
              Tick Company Expense for spending you paid personally and the company repays. It goes onto reports under{' '}
              <a href="/books/expenses">Company Books</a>.
            </p>
            {company.error && <p className="bud-error" role="alert">{company.error}</p>}
            {savings.error && <p className="bud-error" role="alert">{savings.error}</p>}
            {all.length > 0 && (
              <input type="search" className="bud-input bud-search" aria-label="Search categories" placeholder="Search categories"
                value={search} onChange={e => setSearch(e.target.value)} />
            )}
            {categories.length === 0 ? (
              <p className="bud-hint">No categories yet. Add your first one above.</p>
            ) : shown.length === 0 ? (
              <p className="bud-hint" role="status">No categories match “{search.trim()}”.</p>
            ) : (
              <div className="bud-table-wrap"><table className="bud-table">
                <thead>
                  <tr><th scope="col">Category</th><th scope="col">Company Expense</th><th scope="col">Type</th><th scope="col" className="bud-right">Usual per month</th><th scope="col">Rollover</th><th scope="col"><span className="bud-sr">Actions</span></th></tr>
                </thead>
                <tbody>
                  {shown.map(c => (
                    <Fragment key={c.id}>
                    <CompanyRow company={company} categoryId={c.id} name={c.name} columns={6}>
                    <tr className={editingId === c.id ? 'bud-editing-row' : undefined}>
                      <td className="bud-name">{c.name}</td>
                      <td><CompanyTick company={company} categoryId={c.id} name={c.name} /></td>
                      <td>{KIND_LABEL[c.kind]}</td>
                      <td className="bud-right">{c.monthlyCents === null ? 'Set by month' : formatCents(c.monthlyCents)}</td>
                      <td>{c.rollover ? 'Yes' : 'No'}</td>
                      <td className="bud-right"><RetireActions c={c} confirming={confirmId === c.id} editing={editingId === c.id}
                        onAsk={() => setConfirmId(c.id)} onKeep={() => setConfirmId(null)} onConfirm={() => void confirmRetire(c)}
                        onEdit={() => { setMessage(null); setEditingId(open => (open === c.id ? null : c.id)); }} /></td>
                    </tr>
                    {editingId === c.id && (
                      <tr className="bud-edit-row">
                        <td colSpan={6}>
                          <CategoryForm categories={categories} editingId={c.id} submitLabel="Save changes"
                            initial={{ name: c.name, kind: c.kind, amount: c.monthlyCents === null ? '' : centsToDollarInput(c.monthlyCents), rollover: c.rollover }}
                            onSave={value => saveCategory(c.id, value)} onCancel={() => setEditingId(null)} />
                        </td>
                      </tr>
                    )}
                    </CompanyRow>
                    {c.kind === 'savings' && <SavingsRow savings={savings} categoryId={c.id} name={c.name} columns={6} />}
                    </Fragment>
                  ))}
                </tbody>
              </table></div>
            )}
          </section>

          {shownArchived.length > 0 && (
            <section className="dash-card" aria-labelledby="bud-arch-h">
              <h2 id="bud-arch-h" className="dash-card-title">Archived</h2>
              <p className="bud-hint">Their transactions keep them and past months still show them. Nothing new can be added.</p>
              <div className="bud-table-wrap"><table className="bud-table">
                <thead>
                  <tr><th scope="col">Category</th><th scope="col">Company Expense</th>{data.labels.length > 0 && <th scope="col">Label</th>}<th scope="col" className="bud-right">Transactions</th><th scope="col"><span className="bud-sr">Actions</span></th></tr>
                </thead>
                <tbody>
                  {shownArchived.map(c => (
                    <CompanyRow key={c.id} company={company} categoryId={c.id} name={c.name} columns={data.labels.length > 0 ? 5 : 4}>
                    <tr>
                      <td>{c.name}</td>
                      <td><CompanyTick company={company} categoryId={c.id} name={c.name} /></td>
                      {data.labels.length > 0 && (
                        <td><LabelSelect className="bud-input" labels={data.labels} value={c.labelId ?? null} name={`Label of archived ${c.name}`}
                          onChange={labelId => save('that label', () => client.setCategoryLabel(c.id, labelId))} /></td>
                      )}
                      <td className="bud-right">{c.transactionCount}</td>
                      <td className="bud-right">{c.transactionCount === 0 && (
                        <RetireActions c={c} confirming={confirmId === c.id} onAsk={() => setConfirmId(c.id)} onKeep={() => setConfirmId(null)} onConfirm={() => void confirmRetire(c)} />
                      )}</td>
                    </tr>
                    </CompanyRow>
                  ))}
                </tbody>
              </table></div>
            </section>
          )}

          {/* Pinned to the bottom of the view, so that what happened is seen from any row. */}
          {message && <p className="bud-hint bud-notice" role="status">{message}</p>}
        </>
      )}
    </>
  );
}

export default function BudgetCategoriesPage() {
  return (
    <BudgetShell active="/budget/categories" wide>
      <Categories />
    </BudgetShell>
  );
}
