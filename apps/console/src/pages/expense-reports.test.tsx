// @vitest-environment happy-dom
// Company expenses as a person uses them: ticking a category on Budgets, and reviewing, submitting and repaying a report.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';

// The pages link to each other; the router is not under test.
vi.mock('@tanstack/react-router', () => ({ Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a> }));

import { CompanyRow, CompanyTick, useCompanyExpenses, type CompanyClient } from './CompanyExpenseSettings.js';
import { ExpenseReports, ReportView } from './ExpenseReportsPage.js';
import {
  createExpenseClient, ExpenseFailed,
  type ExpenseClient, type ExpenseOverview, type QboLists, type ReportDetail, type SendInfo, type SendPreview,
} from './expense-data.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const lists: QboLists = {
  connected: true, message: null,
  locations: [{ id: 'l1', name: 'Invented Shop' }], classes: [{ id: 'c1', name: 'Operations' }],
  expenseAccounts: [{ id: 'a1', name: 'Supplies' }, { id: 'a2', name: 'Meals' }], taxCodes: [{ id: 't1', name: 'Sales tax' }],
  vendors: [{ id: 'v1', name: 'Invented Person' }],
};

const report = (over: Partial<ReportDetail> = {}): ReportDetail => ({
  id: 'r1', number: 7, periodStart: '2031-03-01', periodEnd: '2031-03-31', location: { id: 'l1', name: 'Invented Shop' },
  label: { id: 'j', name: 'Joint' }, vendor: { id: 'v1', name: 'Invented Person' }, billDate: '2031-03-20', state: 'draft',
  totalCents: 12_500, paidCents: 0, outstandingCents: 12_500, lineCount: 1, changedCount: 0, ownVendor: false, ownBillDate: false,
  billStatus: null, bill: null,
  lines: [{
    id: 'n1', transactionId: 'x1', date: '2031-03-20', account: 'Invented Card', payee: '<b>Hardware</b>', description: '', amountCents: 12_500,
    categoryName: 'Shop supplies', expenseAccount: { id: 'a1', name: 'Supplies' }, taxCode: { id: 't1', name: 'Sales tax' }, qboClass: null,
    own: { expenseAccount: false, taxCode: false, qboClass: false }, memo: '', receiptKept: false, moved: false, changes: [],
  }],
  payments: [],
  ...over,
});

const overview: ExpenseOverview = {
  settings: { frequency: 'monthly', startDate: '2031-03-01' },
  reports: [report(), report({ id: 'r2', number: 8, state: 'part_paid', paidCents: 500, outstandingCents: 12_000 })],
  labels: [{ id: 'j', name: 'Joint', vendor: null }],
  attention: { noLocation: [{ categoryId: 'g', name: 'Travel', transactions: 2 }], unlabelled: [{ account: 'Spare Card', transactions: 1 }] },
  leftOff: [{ transactionId: 'x9', date: '2031-03-02', account: 'Invented Card', payee: 'Cafe', amountCents: 450 }],
};

const fake = (over: Partial<ExpenseClient> = {}): ExpenseClient => ({
  ...createExpenseClient(async () => { throw new Error('not faked'); }),
  lists: vi.fn(async () => lists), overview: vi.fn(async () => overview), report: vi.fn(async () => report()),
  bankRows: vi.fn(async () => []), saveSettings: vi.fn(async () => {}), setLabelVendor: vi.fn(async () => {}), restore: vi.fn(async () => {}),
  updateLine: vi.fn(async () => report()), submit: vi.fn(async () => report({ state: 'submitted' })), leaveOff: vi.fn(async () => {}),
  ...over,
});

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ''; });

async function show(node: ReactNode) {
  const host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => { root!.render(node); });
  const click = (text: string) => act(async () => {
    const found = [...host.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') ?? b.textContent) === text);
    if (!found) throw new Error(`no button ${text}`);
    found.click();
  });
  const choose = (label: string, value: string) => act(async () => {
    const box = host.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!;
    box.value = value;
    box.dispatchEvent(new Event('change', { bubbles: true }));
  });
  const type = (label: string, value: string) => act(async () => {
    const box = host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(box, value);
    box.dispatchEvent(new Event('input', { bubbles: true }));
  });
  return { host, click, choose, type };
}

function Table({ client }: { client: CompanyClient }) {
  const company = useCompanyExpenses((_what, change) => { void change(); }, client);
  return (
    <table><tbody>
      <CompanyRow company={company} categoryId="g" name="Travel" columns={1}>
        <tr><td><CompanyTick company={company} categoryId="g" name="Travel" /></td></tr>
      </CompanyRow>
    </tbody></table>
  );
}

describe('Company Expense on a budget category', () => {
  it('shows the QuickBooks choices once ticked, says when there is no Location, and saves a choice', async () => {
    let ticked = false;
    const client: CompanyClient = {
      lists: vi.fn(async () => lists),
      categories: vi.fn(async () => (ticked ? [{ categoryId: 'g', location: null, qboClass: null, expenseAccount: null, taxCode: null }] : [])),
      saveCategory: vi.fn(async () => { ticked = true; }), removeCategory: vi.fn(async () => { ticked = false; }),
    };
    const { host, choose } = await show(<Table client={client} />);
    expect(host.querySelector('select')).toBeNull();
    const box = () => host.querySelector<HTMLInputElement>('input[aria-label="Company Expense: Travel"]')!;
    await act(async () => { box().click(); });
    expect(client.saveCategory).toHaveBeenCalledWith('g', {});
    expect(box().checked).toBe(true);
    expect(host.textContent).toContain('until it has a Location');
    await choose('Location for Travel', 'l1');
    expect(client.saveCategory).toHaveBeenLastCalledWith('g', { locationId: 'l1' });
    await act(async () => { box().click(); });
    expect(client.removeCategory).toHaveBeenCalledWith('g');
  });

  it('hides the tick, rather than show it unticked, when the settings cannot be read', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    const client: CompanyClient = {
      lists: vi.fn(async () => lists), categories: vi.fn(async () => { throw new Error('down'); }), saveCategory: vi.fn(), removeCategory: vi.fn(),
    };
    const { host } = await show(<Table client={client} />);
    expect(host.querySelector('input')).toBeNull();
    quiet.mockRestore();
  });
});

describe('Expense reports page', () => {
  it('lists reports with what is owed, what needs attention and what was left off', async () => {
    const client = fake();
    const { host, click, choose } = await show(<ExpenseReports client={client} />);
    expect(host.textContent).toContain('Still owed on submitted reports: $120.00');
    expect(host.textContent).toContain('In drafts: $125.00');
    expect(host.textContent).toContain('Travel has no Location');
    expect(host.textContent).toContain('Spare Card has no label');
    await choose('Vendor paid for Joint', 'v1');
    expect(client.setLabelVendor).toHaveBeenCalledWith('j', 'v1');
    await click('Restore Cafe on 2031-03-02');
    expect(client.restore).toHaveBeenCalledWith('x9');
    await click('Open report 7');
    expect(client.report).toHaveBeenCalledWith('r1');
    expect(host.textContent).toContain('Report #7');
  });

  it('edits a draft line, shows bank text as text and submits exactly the lines on screen', async () => {
    const client = fake();
    const { host, click, choose } = await show(<ReportView id="r1" lists={lists} client={client} onBack={() => {}} />);
    expect(host.querySelector('li b')).toBeNull();
    expect(host.textContent).toContain('<b>Hardware</b>');
    const account = host.querySelector<HTMLSelectElement>('select[aria-label="Expense account for <b>Hardware</b> on 2031-03-20"]')!;
    expect(account.options[account.selectedIndex]!.textContent).toBe('Supplies (from category)');
    await choose('Class for <b>Hardware</b> on 2031-03-20', 'c1');
    expect(client.updateLine).toHaveBeenCalledWith('r1', 'n1', { classId: 'c1' });
    await click('Submit report');
    expect(client.submit).toHaveBeenCalledWith('r1', ['n1']);
    expect(host.textContent).toContain('Repayment');
  });

  it('goes back to the list when leaving off the last line removes the report', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    const onBack = vi.fn();
    let gone = false;
    const client = fake({
      report: vi.fn(async () => { if (gone) throw new ExpenseFailed('No such report', 404); return report(); }),
      leaveOff: vi.fn(async () => { gone = true; }),
    });
    const { click } = await show(<ReportView id="r1" lists={lists} client={client} onBack={onBack} />);
    await click('Leave off <b>Hardware</b> on 2031-03-20');
    expect(onBack).toHaveBeenCalled();
    quiet.mockRestore();
  });

  it('applies part of a bank payment, and records a doubtful one only after it is confirmed', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    const submitted = report({ state: 'submitted' });
    const row = { batchId: 'ab', rowId: 'p1', account: 'x-chequing', date: '2031-04-05', description: 'TRANSFER', amountCents: 20_000, remainingCents: 20_000, waitingForAgent: false, notes: [] };
    const pay = vi.fn(async () => submitted)
      .mockRejectedValueOnce(new ExpenseFailed('check', 409, [{ kind: 'already_booked', message: 'The books run found it in QuickBooks' }]));
    const client = fake({ report: vi.fn(async () => submitted), bankRows: vi.fn(async () => [row, { ...row, rowId: 'w', description: 'WAITING', waitingForAgent: true }]), pay });
    const { host, click, type } = await show(<ReportView id="r1" lists={lists} client={client} onBack={() => {}} />);
    const amount = 'Amount to apply from TRANSFER on 2031-04-05';
    expect(host.querySelector<HTMLInputElement>(`input[aria-label="${amount}"]`)!.value).toBe('125.00');
    expect(host.querySelector<HTMLButtonElement>('button[aria-label="Apply WAITING on 2031-04-05"]')!.disabled).toBe(true);
    await type(amount, '40');
    await click('Apply TRANSFER on 2031-04-05');
    expect(pay).toHaveBeenLastCalledWith('r1', { batchId: 'ab', rowId: 'p1', amountCents: 4_000 });
    expect(host.textContent).toContain('Check before recording');
    await click('Record anyway');
    expect(pay).toHaveBeenLastCalledWith('r1', { batchId: 'ab', rowId: 'p1', amountCents: 4_000, confirm: ['already_booked'] });
    expect(host.textContent).not.toContain('Check before recording');
    quiet.mockRestore();
  });
});

const sent = (over: Partial<SendInfo> = {}): SendInfo =>
  ({ id: 's1', status: 'sent', linked: false, docNumber: 'CE-7-abc', qboId: '501', problem: null, attemptedAt: '2031-04-01T00:00:00Z', ...over });

const preview = (over: Partial<SendPreview> = {}): SendPreview => ({
  kind: 'bill', company: 'Invented Company', environment: 'production', vendor: 'Invented Person', date: '2031-03-20', docNumber: 'CE-7-abc',
  totalCents: 12_500, lines: [{ text: '2031-03-20 Hardware · Supplies', amountCents: 12_500 }], payload: { DocNumber: 'CE-7-abc' }, hash: 'h1',
  blockers: [], warnings: [], notes: [], location: null, bank: null, accounts: [], accountId: null, links: [], ...over,
});

describe('sending to QuickBooks', () => {
  const submitted = (over: Partial<ReportDetail> = {}) => report({ state: 'submitted', ...over });
  const sendButton = (host: HTMLElement, what = 'bill') =>
    [...host.querySelectorAll('button')].find(b => b.textContent === `Send ${what} to QuickBooks`) as HTMLButtonElement | undefined;

  it('sends only from a preview, after what needs checking is ticked', async () => {
    const sendBill = vi.fn(async () => submitted({ bill: sent() }));
    const client = fake({
      report: vi.fn(async () => submitted()), sendBill,
      previewBill: vi.fn(async () => preview({ warnings: [{ kind: 'similar_bill', message: 'A bill like this is there' }] })),
    });
    const { host, click } = await show(<ReportView id="r1" lists={lists} client={client} onBack={() => {}} />);
    expect(sendButton(host)).toBeUndefined();
    await click('Preview bill');
    expect(host.textContent).toContain('Invented Company');
    expect(host.textContent).toContain('your live books');
    expect(sendButton(host)!.disabled).toBe(true);
    expect(sendBill).not.toHaveBeenCalled();
    await act(async () => { host.querySelector<HTMLInputElement>('.exp-preview input[type="checkbox"]')!.click(); });
    await click('Send bill to QuickBooks');
    expect(sendBill).toHaveBeenCalledWith('r1', 'h1', ['similar_bill']);
    expect(host.textContent).toContain('In QuickBooks');
    expect(host.textContent).toContain('cannot be reopened');
    expect(sendButton(host)).toBeUndefined();
  });

  it('cannot send what is blocked, and cancelling sends nothing', async () => {
    const sendBill = vi.fn();
    const client = fake({ report: vi.fn(async () => submitted()), sendBill, previewBill: vi.fn(async () => preview({ payload: null, hash: null, blockers: ['No longer in QuickBooks: class'] })) });
    const { host, click } = await show(<ReportView id="r1" lists={lists} client={client} onBack={() => {}} />);
    await click('Preview bill');
    expect(sendButton(host)!.disabled).toBe(true);
    expect(host.textContent).toContain('No longer in QuickBooks');
    await click('Cancel');
    expect(host.querySelector('.exp-preview')).toBeNull();
    expect(sendBill).not.toHaveBeenCalled();
  });

  it('offers to check or drop an attempt with no clear answer, never to send it again unseen', async () => {
    const settleSend = vi.fn(async () => {});
    const client = fake({ report: vi.fn(async () => submitted({ bill: sent({ status: 'unclear', qboId: null, problem: 'No answer' }) })), settleSend });
    const { host, click } = await show(<ReportView id="r1" lists={lists} client={client} onBack={() => {}} />);
    expect(host.textContent).toContain('Needs checking');
    expect(host.querySelector('button[aria-label="Drop this attempt: the bill"]')).not.toBeNull();
    expect(host.textContent).not.toContain('Send again');
    await click('Check QuickBooks: the bill');
    expect(settleSend).toHaveBeenCalledWith('s1', 'check');
  });

  it('previews a payment again for the account chosen, and can link the one already there', async () => {
    const payment = { id: 'p1', amountCents: 4_000, paidOn: '2031-04-05', note: '', bank: null, send: null };
    const accounts = [{ id: '35', name: 'Chequing', card: false }];
    const previewPayment = vi.fn(async (_id: string, _pid: string, accountId: string | null) => preview({
      kind: 'bill_payment', accounts, accountId, hash: accountId ? 'h2' : null, payload: accountId ? {} : null,
      blockers: accountId ? [] : ['Choose the account it was paid from'],
      bank: { account: 'x-chequing', date: '2031-04-05', description: 'Invented transfer', amountCents: 6_000 },
      links: [{
        qboId: '77', date: '2031-04-09', totalCents: 4_000, docNumber: '', account: 'Chequing', bills: [{ reportNumber: 7, amountCents: 4_000 }],
        warnings: [{ kind: 'link_date', message: 'It is dated 2031-04-09' }],
      }],
    }));
    const unsent = () => submitted({ bill: sent(), payments: [payment], paidCents: 4_000, outstandingCents: 8_500 });
    const sendPayment = vi.fn(async () => unsent());
    const linkPayment = vi.fn(async () => unsent());
    const client = fake({ report: vi.fn(async () => unsent()), previewPayment, sendPayment, linkPayment });
    const { host, click, choose } = await show(<ReportView id="r1" lists={lists} client={client} onBack={() => {}} />);
    const look = 'Preview the QuickBooks payment of $40.00 on 2031-04-05';
    await click(look);
    expect(previewPayment).toHaveBeenLastCalledWith('r1', 'p1', null);
    expect(sendButton(host, 'bill payment')!.disabled).toBe(true);
    await choose('Paid from', '35');
    expect(previewPayment).toHaveBeenLastCalledWith('r1', 'p1', '35');
    await click('Send bill payment to QuickBooks');
    expect(sendPayment).toHaveBeenCalledWith('r1', 'p1', '35', 'h2', []);
    await click(look);
    expect(host.textContent).toContain('From the bank payment of $60.00 on 2031-04-05');
    expect(host.textContent).toContain('Chequing');
    expect(host.textContent).toContain('Pays $40.00 of report #7');
    // An entry that differs is linked only once that is ticked.
    const link = () => host.querySelector<HTMLButtonElement>('button[aria-label="Link QuickBooks entry 77"]')!;
    expect(link().disabled).toBe(true);
    await act(async () => { host.querySelector<HTMLInputElement>('.exp-link input[type="checkbox"]')!.click(); });
    await click('Link QuickBooks entry 77');
    expect(linkPayment).toHaveBeenCalledWith('r1', 'p1', '77', null, ['link_date']);
  });
});

describe('expense client', () => {
  it('keeps what the server asks to have confirmed', async () => {
    const client = createExpenseClient(async () => new Response(JSON.stringify({ error: 'check it', warnings: [{ kind: 'duplicate', message: 'check it' }] }), { status: 409 }));
    await expect(client.pay('r1', { amountCents: 1, paidOn: '2031-01-01', note: '' }))
      .rejects.toMatchObject({ message: 'check it', status: 409, warnings: [{ kind: 'duplicate' }] });
  });
});
