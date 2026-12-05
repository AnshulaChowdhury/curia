// @vitest-environment happy-dom
// The Project Manager's card, used as the owner uses it: reading what is proposed, unticking, editing, choosing between
// files that disagree, keeping the files, approving, discarding, and a failure.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { useVentureProposal } from './useVentureProposal.js';
import { VentureProposalCard } from './VentureProposalCard.js';
import { onScreen } from './ProjectsAssistant.js';
import { withoutPageNote } from './chat-utils.js';
import type { Revision, VentureProposal } from './venture-proposal-client.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const proposal: VentureProposal = {
  id: 'p1', nodeId: 'n1', business: 'Acme Works', summary: 'A first quarter', expiresAt: '',
  changes: [
    { key: '0', kind: 'rock', title: 'Launch the price list', detail: 'owner, quarter from 2027-01-01', editable: { title: 'Launch the price list', quarterStart: '2027-01-01' } },
    { key: '1', kind: 'todo', title: 'Book the printer', detail: 'owner, due in a week', editable: { title: 'Book the printer' } },
  ],
};
const fromFiles: VentureProposal = {
  ...proposal, openChoices: 1,
  sourceFiles: [{ fileId: 'f1', kind: 'business_plan', filename: 'plan.pdf' }, { fileId: 'f2', kind: 'other', filename: 'pro-forma.xlsx' }],
  changes: [
    { key: '0', kind: 'vision', title: 'Vision draft', detail: 'core focus, 1-year plan; fills empty fields of the draft, never adopted', source: 'plan.pdf p.1', editable: {} },
    { key: '1', kind: 'measurable', title: 'Weekly revenue', detail: 'currency, typed in weekly', source: 'both files', derived: 'yearly figure / 52', editable: { name: 'Weekly revenue' },
      choices: [{ field: 'target', options: [{ value: 57692, source: 'plan.pdf p.2' }, { value: 46154, source: 'pro-forma.xlsx P&L!B2' }] }] },
    { key: '2', kind: 'issue', title: 'Rent is rising', detail: 'long term', source: 'plan.pdf p.3', editable: { title: 'Rent is rising' } },
  ],
};

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ''; });

type Client = NonNullable<Parameters<typeof useVentureProposal>[3]>;

function Harness({ client, onApplied }: { client: Client; onApplied: () => void }) {
  const plan = useVentureProposal('chat-1', false, onApplied, client);
  return (
    <VentureProposalCard proposal={plan.proposal} outcome={plan.outcome} error={plan.error} busy={plan.busy} blocked={plan.blocked} calibrationOff={plan.calibrationOff} note={plan.note}
      onApply={() => void plan.apply()} onDiscard={() => void plan.discard()} onDismiss={plan.dismiss}
      onRevise={r => void plan.revise(r)} onSaveFiles={() => void plan.saveFiles()} />
  );
}

async function show(client: Client) {
  const onApplied = vi.fn();
  const host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => { root!.render(<Harness client={client} onApplied={onApplied} />); });
  const button = (text: string) => [...host.querySelectorAll('button')].find(b => b.textContent === text);
  const click = (text: string) => act(async () => { button(text)!.click(); });
  const type = (input: HTMLInputElement, value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  return { host, button, click, type, onApplied };
}

describe('the projects proposal card', () => {
  it('shows what the server stored, grouped, and says nothing has changed yet', async () => {
    const { host } = await show({ pending: async () => proposal, apply: vi.fn(), discard: vi.fn() });
    expect(host.textContent).toContain('Proposed for Acme Works: 2');
    expect(host.textContent).toContain('Nothing has been changed yet');
    expect(host.textContent).toContain('Rock: Launch the price list');
    expect(host.textContent).toContain('To-do: Book the printer');
    expect([...host.querySelectorAll('summary')].map(s => s.textContent)).toEqual(['Rocks (1)', 'Tasks and to-dos (1)']);
  });
  it('applies, says how many changes were made and files kept, and asks the page to read again', async () => {
    const apply = vi.fn(async () => ({ applied: 2, business: 'Acme Works', filed: 2 }));
    const { host, click, onApplied } = await show({ pending: async () => proposal, apply, discard: vi.fn() });
    await click('Apply');
    expect(apply).toHaveBeenCalledWith('p1', 'chat-1');
    expect(host.textContent).toContain('Made 2 changes to Acme Works. Kept 2 files with it.');
    expect(onApplied).toHaveBeenCalledOnce();
  });
  it('discards without changing anything', async () => {
    const discard = vi.fn(async () => {});
    const { host, click, onApplied } = await show({ pending: async () => proposal, apply: vi.fn(), discard });
    await click('Discard');
    expect(discard).toHaveBeenCalledWith('p1', 'chat-1');
    expect(host.textContent).toContain('Nothing was changed');
    expect(onApplied).not.toHaveBeenCalled();
  });
  it('keeps the card and shows the reason when applying fails', async () => {
    const apply = vi.fn(async () => { throw new Error('That goal was dropped. Nothing was changed.'); });
    const { host, click, onApplied } = await show({ pending: async () => proposal, apply, discard: vi.fn() });
    await click('Apply');
    expect(host.textContent).toContain('Nothing was changed.');
    expect(host.textContent).toContain('Proposed for Acme Works');
    expect(onApplied).not.toHaveBeenCalled();
  });
  it('tells the assistant which business is on screen', () => {
    expect(onScreen('n1')).toContain('business id n1');
    expect(onScreen(undefined)).toContain('no business chosen');
  });
  it('names the business on screen, on one line, and the chat shows only what the owner typed', () => {
    expect(onScreen('n1', 'Moonray Coffee')).toBe('[On the Projects page, business "Moonray Coffee", id n1]\n');
    expect(onScreen('n1', 'Odd ]\nname')).toBe('[On the Projects page, business "Odd name", id n1]\n');
    expect(withoutPageNote(`${onScreen('n1', 'Moonray Coffee')}applied`)).toBe('applied');
    expect(withoutPageNote(`${onScreen(undefined)}hello`)).toBe('hello');
    expect(withoutPageNote('[a note of my own]\nhello')).toBe('[a note of my own]\nhello');
  });
});

describe('a proposal made from a plan and pro forma', () => {
  const reviseWith = (next: VentureProposal, alsoUnticked: string[] = []) => vi.fn(async (_id: string, _chat: string, _r: Revision) => ({ proposal: next, alsoUnticked }));

  it('asks the owner to decide where the files disagree, picks nothing for them, and holds Apply until they do', async () => {
    const settled: VentureProposal = {
      ...fromFiles, openChoices: 0,
      changes: fromFiles.changes.map(c => (c.key === '1' ? { ...c, choices: undefined, settled: [{ field: 'target', value: 46154, source: 'pro-forma.xlsx P&L!B2' }], editable: { name: 'Weekly revenue', target: 46154 } } : c)),
    };
    const revise = reviseWith(settled);
    const { host, button } = await show({ pending: async () => fromFiles, apply: vi.fn(), discard: vi.fn(), revise });
    expect(host.textContent).toContain('Decide these');
    const radios = [...host.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
    expect(radios).toHaveLength(2);
    expect(radios.every(r => !r.checked)).toBe(true);
    expect(host.textContent).toContain('57692 from plan.pdf p.2');
    expect(host.textContent).toContain('46154 from pro-forma.xlsx P&L!B2');
    expect(button('Apply')!.disabled).toBe(true);
    expect(host.textContent).toContain('1 left to decide');
    await act(async () => { radios[1]!.click(); });
    expect(revise).toHaveBeenCalledWith('p1', 'chat-1', { settle: { 1: { target: { option: 1 } } } });
    expect(host.textContent).not.toContain('Decide these');
    expect(host.textContent).toContain('Target: you chose 46154 (pro-forma.xlsx P&L!B2).');
    expect(button('Apply')!.disabled).toBe(false);
  });

  it('takes a value the owner types instead of either file\'s', async () => {
    const revise = reviseWith({ ...fromFiles, openChoices: 0 });
    const { host, click, type } = await show({ pending: async () => fromFiles, apply: vi.fn(), discard: vi.fn(), revise });
    await type(host.querySelector<HTMLInputElement>('input[aria-label="Other value for Target"]')!, '50000');
    await click('Use');
    expect(revise).toHaveBeenCalledWith('p1', 'chat-1', { settle: { 1: { target: { value: 50000 } } } });
  });

  it('shows where each item came from, and marks a derived figure', async () => {
    const { host } = await show({ pending: async () => fromFiles, apply: vi.fn(), discard: vi.fn() });
    expect(host.textContent).toContain('From plan.pdf p.3.');
    expect(host.querySelector('.ven-derived')!.textContent).toBe('Derived: yearly figure / 52');
    expect([...host.querySelectorAll('summary')].map(s => s.textContent)).toEqual(['Vision (1)', 'Scorecard (1)', 'Issues (1)']);
  });

  it('unticks an item and says what else went with it', async () => {
    const revise = reviseWith({ ...fromFiles, changes: fromFiles.changes.map(c => (c.key === '2' ? { ...c, excluded: true as const } : c)) }, ['3']);
    const { host } = await show({ pending: async () => fromFiles, apply: vi.fn(), discard: vi.fn(), revise });
    await act(async () => { host.querySelector<HTMLInputElement>('input[aria-label="Untick Rent is rising"]')!.click(); });
    expect(revise).toHaveBeenCalledWith('p1', 'chat-1', { exclude: ['2'] });
    expect(host.textContent).toContain('Proposed for Acme Works: 2 of 3');
    expect(host.textContent).toContain('Also unticked 1 item that goes under it.');
  });

  it('edits an item in place, sending only what changed', async () => {
    const revise = reviseWith(fromFiles);
    const { host, click, type } = await show({ pending: async () => fromFiles, apply: vi.fn(), discard: vi.fn(), revise });
    const edit = [...host.querySelectorAll('button')].filter(b => b.textContent === 'Edit');
    expect(edit).toHaveLength(1); // the vision is edited on the Vision tab; the open choice is decided, not edited
    await act(async () => { edit[0]!.click(); });
    await type(host.querySelector<HTMLInputElement>('.ven-edit input')!, 'Rent keeps rising');
    await click('Save');
    expect(revise).toHaveBeenCalledWith('p1', 'chat-1', { edits: { 2: { title: 'Rent keeps rising' } } });
  });

  it('relabels a file and keeps the files with the business without applying anything', async () => {
    const revise = reviseWith(fromFiles);
    const saveFiles = vi.fn(async () => ({ filed: 2, alreadyThere: 0, business: 'Acme Works' }));
    const apply = vi.fn();
    const { host, click } = await show({ pending: async () => fromFiles, apply, discard: vi.fn(), revise, saveFiles });
    const select = host.querySelector<HTMLSelectElement>('select[aria-label="What pro-forma.xlsx is"]')!;
    await act(async () => { select.value = 'pro_forma'; select.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(revise).toHaveBeenCalledWith('p1', 'chat-1', { fileKinds: { f2: 'pro_forma' } });
    await click('Save the files only');
    expect(saveFiles).toHaveBeenCalledWith('p1', 'chat-1');
    expect(host.textContent).toContain('Kept 2 files with Acme Works. Nothing else was changed.');
    expect(apply).not.toHaveBeenCalled();
  });

  it('says when a revised proposal from the assistant resets the owner\'s unticks and choices', async () => {
    let current: VentureProposal = fromFiles;
    const client = { pending: vi.fn(async () => current), apply: vi.fn(), discard: vi.fn() };
    function Watch({ replying }: { replying: boolean }) {
      const state = useVentureProposal('chat-1', replying, undefined, client);
      return <p data-id={state.proposal?.id ?? ''}>{state.note}</p>;
    }
    const host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    await act(async () => { root!.render(<Watch replying={false} />); });
    expect(host.querySelector('p')!.dataset['id']).toBe('p1');
    expect(host.querySelector('p')!.textContent).toBe('');
    // The owner asks for a change; the assistant replies with a new proposal, which replaces the one on the card.
    current = { ...fromFiles, id: 'p2' };
    await act(async () => { root!.render(<Watch replying />); });
    await act(async () => { root!.render(<Watch replying={false} />); });
    expect(host.querySelector('p')!.dataset['id']).toBe('p2');
    expect(host.querySelector('p')!.textContent).toBe('The Project Manager sent a revised proposal. Earlier unticks and choices were reset.');
  });

describe('a pro forma read from an uploaded one', () => {
  const checked: VentureProposal = {
    id: 'p3', nodeId: 'n1', business: 'Acme Works', summary: '', expiresAt: '', openChoices: 0,
    changes: [{
      key: '0', kind: 'pro_forma', title: 'Pro forma draft', detail: '3 years from 2027-01; lands as a draft, never adopted', editable: {},
      calibration: { tolerancePct: 2, matched: 1, off: 1, results: [
        { metric: 'revenue', year: 1, valueCents: 6000000, modelCents: 6000000, diffPct: 0, matches: true, source: 'P&L!C5' },
        { metric: 'netIncome', year: 1, valueCents: 1000000, modelCents: 500000, diffPct: -50, matches: false, source: 'P&L!C20' },
      ] },
    }],
  };

  it('shows the server\'s check against the file\'s totals, and says on Apply how many are off', async () => {
    const apply = vi.fn(async () => ({ applied: 1, business: 'Acme Works', filed: 1 }));
    const { host, button } = await show({ pending: async () => checked, apply, discard: vi.fn() });
    expect(host.textContent).toContain('Checked: 1 of 2 totals are more than 2% off the uploaded pro forma.');
    const off = host.querySelector('.ven-calibration tr.pf-off')!;
    expect(off.textContent).toContain('netIncome');
    expect(off.textContent).toContain('-50%');
    expect(off.getAttribute('title')).toBe('P&L!C20');
    expect(button('Apply with 1 total off')!.disabled).toBe(false);
    expect([...host.querySelectorAll('summary')].map(x => x.textContent)).toEqual(['Pro forma (1)']);
  });

  it('counts the totals off so a bare "yes" is not taken as applying it', async () => {
    const seen: number[] = [];
    function Watch() {
      const state = useVentureProposal('chat-1', false, undefined, { pending: async () => checked, apply: vi.fn(), discard: vi.fn() });
      seen.push(state.calibrationOff);
      return null;
    }
    const host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    await act(async () => { root!.render(<Watch />); });
    expect(seen[seen.length - 1]).toBe(1);
  });
});
});
