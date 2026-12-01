// Marking budget categories as company expenses, on the Categories page: a tick per category and, once ticked, how
// QuickBooks should book it. A category with no location reaches no report.
import { Fragment, useCallback, useEffect, useState, type ReactNode } from 'react';
import { expenseClient, type CategoryChoices, type CategorySetting, type ExpenseClient, type QboLists } from './expense-data.js';
import { QboSelect } from './QboSelect.js';

export type CompanyClient = Pick<ExpenseClient, 'categories' | 'saveCategory' | 'removeCategory' | 'lists'>;
type Save = (what: string, change: () => Promise<void>) => void;

export interface CompanyExpenses {
  /** Null until read, or when it could not be: the ticks are hidden rather than shown wrong. */
  settings: Map<string, CategorySetting> | null;
  lists: QboLists | null;
  error: string | null;
  tick: (categoryId: string, on: boolean) => void;
  choose: (categoryId: string, choices: CategoryChoices) => void;
}

/** Reads and saves the settings. A failure here costs only these controls, never the budget page. */
export function useCompanyExpenses(save: Save, client: CompanyClient = expenseClient): CompanyExpenses {
  const [settings, setSettings] = useState<Map<string, CategorySetting> | null>(null);
  const [lists, setLists] = useState<QboLists | null>(null);
  const [error, setError] = useState<string | null>(null);

  const read = useCallback(async () => {
    try {
      setSettings(new Map((await client.categories()).map(c => [c.categoryId, c])));
      setError(null);
    } catch (err) {
      console.error('company expense settings failed to load', err);
      setError('Company expense settings could not be loaded.');
    }
  }, [client]);
  useEffect(() => { void read(); }, [read]);
  useEffect(() => {
    client.lists().then(setLists).catch((err: unknown) => {
      console.error('QuickBooks lists failed to load', err);
      setError('The QuickBooks lists could not be loaded.');
    });
  }, [client]);

  const apply = (change: () => Promise<void>) => save('that company expense setting', async () => {
    await change();
    await read();
  });
  return {
    settings, lists, error,
    tick: (id, on) => apply(() => (on ? client.saveCategory(id, {}) : client.removeCategory(id))),
    choose: (id, choices) => apply(() => client.saveCategory(id, choices)),
  };
}

export function CompanyTick({ company, categoryId, name }: { company: CompanyExpenses; categoryId: string; name: string }) {
  if (!company.settings) return null;
  return (
    <input type="checkbox" aria-label={`Company Expense: ${name}`} checked={company.settings.has(categoryId)}
      onChange={e => company.tick(categoryId, e.target.checked)} />
  );
}

const CHOICES = [
  { key: 'location', send: 'locationId', list: 'locations', label: 'Location' },
  { key: 'qboClass', send: 'classId', list: 'classes', label: 'Class' },
  { key: 'expenseAccount', send: 'accountId', list: 'expenseAccounts', label: 'Expense account' },
  { key: 'taxCode', send: 'taxCodeId', list: 'taxCodes', label: 'Tax code' },
] as const;

/** A category's table row, followed by its QuickBooks choices when it is a company expense. */
export function CompanyRow({ company, categoryId, name, columns, children }: {
  company: CompanyExpenses; categoryId: string; name: string; columns: number; children: ReactNode;
}) {
  const setting = company.settings?.get(categoryId);
  return (
    <Fragment>
      {children}
      {setting && (
        <tr className="exp-choices-row">
          <td colSpan={columns}>
            <div className="exp-category">
            <div className="exp-choices">
              {CHOICES.map(c => (
                <label key={c.key} className="bud-field">
                  <span>{c.label}</span>
                  <QboSelect name={`${c.label} for ${name}`} options={company.lists?.[c.list] ?? []} value={setting[c.key]}
                    empty="Choose…" disabled={!company.lists?.connected}
                    onChange={id => company.choose(categoryId, { [c.send]: id })} />
                </label>
              ))}
            </div>
            {!setting.location && <p className="bud-hint">Nothing in this category reaches an expense report until it has a Location.</p>}
            {company.lists && !company.lists.connected && <p className="bud-hint">{company.lists.message}</p>}
            </div>
          </td>
        </tr>
      )}
    </Fragment>
  );
}
