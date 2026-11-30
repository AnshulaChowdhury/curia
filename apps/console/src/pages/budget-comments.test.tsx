// @vitest-environment happy-dom
// Comments on the month grid and the card for proposed ones, used as a person uses them.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { PlanGrid } from './PlanGrid.js';
import { formatMonth, type BudgetComment, type BudgetPlan } from './budget-utils.js';
import { CommentProposalCard } from './chat/CommentProposalCard.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const plan: BudgetPlan = { months: ['2031-03', '2031-04'], categories: [
  { categoryId: 'f', name: 'Food', kind: 'expense', amounts: [{ cents: 10000, own: false }, { cents: 10000, own: false }] },
] };
const comment = (over: Partial<BudgetComment>): BudgetComment =>
  ({ id: 'n', categoryId: 'f', category: 'Food', month: '2031-03', text: '<i>hosting</i>', author: 'assistant', createdAt: '2031-03-02T12:00:00Z', ...over });
const march = formatMonth('2031-03');
const nothing = () => {};

let root: Root | null = null;
beforeEach(() => { vi.clearAllMocks(); });
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ''; });
async function show(element: ReactElement) {
  const host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => { root!.render(element); });
  const named = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  const button = (text: string) => [...host.querySelectorAll('button')].find(b => b.textContent === text)!;
  const click = (target: HTMLElement) => act(async () => { target.click(); });
  const write = (text: string) => act(async () => {
    const box = host.querySelector('dialog textarea') as HTMLTextAreaElement;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, text);
    box.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const submit = () => act(async () => { (host.querySelector('dialog form') as HTMLFormElement).dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
  return { host, named, button, click, write, submit };
}

const grid = (comments: BudgetComment[] | null, add = vi.fn(async () => {}), remove = vi.fn(async () => {})) =>
  <PlanGrid plan={plan} comments={comments} onSet={nothing} onAddComment={add} onDeleteComment={remove} />;

describe('comments on the grid', () => {
  it('offers them on every heading, and marks only the amounts that have some', async () => {
    const { named } = await show(grid([comment({}), comment({ id: 'm', categoryId: null, category: null, text: 'tax' })]));
    expect(named('Add a comment on Food')).not.toBeNull();
    expect(named(`1 comment on ${march}`)).not.toBeNull();
    expect(named(`Add a comment on ${formatMonth('2031-04')}`)).not.toBeNull();
    expect(named(`1 comment on Food, ${march}`)).not.toBeNull();
    expect(named(`Add a comment on Food, ${formatMonth('2031-04')}`)).toBeNull();
  });

  it('shows what is there as text, with who wrote it, and deletes only after asking', async () => {
    const remove = vi.fn(async () => {});
    const { host, named, button, click } = await show(grid([comment({})], undefined, remove));
    await click(named(`1 comment on Food, ${march}`)!);
    const dialog = host.querySelector('dialog')!;
    expect(dialog.open).toBe(true);
    expect(dialog.querySelector('i')).toBeNull();
    expect(dialog.textContent).toContain('<i>hosting</i>');
    expect(dialog.textContent).toContain('Assistant');
    await click(button('Close'));
    expect(host.querySelector('dialog')).toBeNull();
    await click(named(`1 comment on Food, ${march}`)!);
    await click(button('Delete'));
    expect(remove).not.toHaveBeenCalled();
    await click(button('Delete it'));
    expect(remove).toHaveBeenCalledWith('n');
  });

  it('adds a comment to a selected amount', async () => {
    const add = vi.fn(async () => {});
    const { host, named, button, click, write, submit } = await show(grid([], add));
    expect(button('Comment on selected amount').disabled).toBe(true);
    await act(async () => { host.querySelector<HTMLInputElement>(`input[aria-label="Food, ${march}"]`)!.focus(); });
    await click(named(`Comment on Food, ${march}`)!);
    await write('  Holiday hosting  ');
    await submit();
    expect(add).toHaveBeenCalledWith({ categoryId: 'f', month: '2031-03' }, 'Holiday hosting');
    expect((host.querySelector('dialog textarea') as HTMLTextAreaElement).value).toBe('');
    expect(document.activeElement).toBe(host.querySelector('dialog textarea'));
  });

  it('keeps the words and says why when saving fails', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    const add = vi.fn(async () => { throw new Error('There are already 20 comments there.'); });
    const { host, named, click, write, submit } = await show(grid([], add));
    await click(named('Add a comment on Food')!);
    await write('note');
    await submit();
    expect(add).toHaveBeenCalledWith({ categoryId: 'f', month: null }, 'note');
    expect(host.querySelector('[role="alert"]')!.textContent).toBe('The comment was not saved. There are already 20 comments there.');
    expect((host.querySelector('dialog textarea') as HTMLTextAreaElement).value).toBe('note');
    quiet.mockRestore();
  });

  it('says when they could not be loaded, and offers none', async () => {
    const { host } = await show(grid(null));
    expect(host.textContent).toContain('Comments could not be loaded.');
    expect(host.querySelector('.bud-comment-btn')).toBeNull();
  });
});

describe('CommentProposalCard', () => {
  it('says where each comment goes, as text, and that nothing is added yet', async () => {
    const proposal = { id: 'p', expiresAt: '', changes: [
      { categoryId: 'f', category: 'Food', month: '2031-03', text: '<i>a</i>' },
      { categoryId: 'f', category: 'Food', month: null, text: 'b' },
      { categoryId: null, category: null, month: '2031-03', text: 'c' },
    ] };
    const { host } = await show(<CommentProposalCard proposal={proposal} outcome={null} error={null} busy={false} onApply={nothing} onDiscard={nothing} onDismiss={nothing} />);
    expect(host.querySelector('i')).toBeNull();
    expect([...host.querySelectorAll('li')].map(li => li.textContent)).toEqual([`Food, ${march}: <i>a</i>`, 'Category Food: b', `Month ${march}: c`]);
    expect(host.textContent).toContain('Nothing has been added yet.');
  });
});
