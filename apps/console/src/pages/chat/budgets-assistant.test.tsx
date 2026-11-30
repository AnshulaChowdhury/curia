// @vitest-environment happy-dom
// The assistant on the Budgets page, used as a person uses it: reading a proposal above the grid, approving it, and
// editing a figure it also changes.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { BudgetsAssistant } from './BudgetChat.js';
import { staleFigures } from './stale-figures.js';
import type { BudgetPlan } from '../budget-utils.js';
import type { Proposal } from './proposal-client.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const chat = vi.hoisted(() => ({
  send: vi.fn(async () => {}), work: null as unknown,
  budget: vi.fn(async (): Promise<unknown> => ({ proposal: null, projection: null })), apply: vi.fn(async () => ({ created: 0, updated: 1, archived: 0 })),
  rules: vi.fn(async (): Promise<unknown> => null),
  comments: vi.fn(async (): Promise<unknown> => null), addComments: vi.fn(async () => ({ added: 1 })),
}));
vi.mock('./useChatSession.js', () => ({
  useChatSession: () => ({ messages: [], sending: false, work: chat.work, hasMore: false, loadingHistory: false, send: chat.send, loadMore: async () => {}, conversationId: 'chat-1', ready: true, ensureConversationId: () => 'chat-1' }),
}));
vi.mock('./proposal-client.js', async original => ({
  ...(await original<typeof import('./proposal-client.js')>()),
  proposalClient: { pending: chat.budget, apply: chat.apply, discard: vi.fn(), setAmount: vi.fn(), setType: vi.fn() },
}));
vi.mock('./rule-proposal-client.js', async original => ({
  ...(await original<typeof import('./rule-proposal-client.js')>()),
  ruleProposalClient: { pending: chat.rules, apply: vi.fn(), discard: vi.fn() },
}));
vi.mock('./comment-proposal-client.js', async original => ({
  ...(await original<typeof import('./comment-proposal-client.js')>()),
  commentProposalClient: { pending: chat.comments, apply: chat.addComments, discard: vi.fn() },
}));

const plan = (rent: number | null): BudgetPlan => ({
  months: ['2031-03', '2031-04'],
  categories: [{ categoryId: 'r', name: 'Rent', kind: 'expense', amounts: [{ cents: rent, own: true }, { cents: 100, own: true }] }],
});
const proposal: Proposal = { id: 'p', expiresAt: '', rows: [{ action: 'update', name: 'Rent', kind: 'expense', previousKind: 'expense', amounts: [{ month: '2031-03', cents: 250000, was: 200000 }] }] };

let root: Root | null = null;
beforeEach(() => { vi.clearAllMocks(); chat.comments.mockImplementation(async () => null); chat.rules.mockImplementation(async () => null); window.matchMedia = ((query: string) => ({ matches: query === '(min-width: 1200px)' })) as never; chat.work = null; chat.budget.mockImplementation(async () => ({ proposal, projection: null })); });
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ''; });

async function show(over: { rent?: number | null; saving?: boolean } = {}) {
  const onChanged = vi.fn();
  const host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  const element = (o: typeof over): ReactElement => (
    <BudgetsAssistant plan={plan(o.rent === undefined ? 200000 : o.rent)} saving={o.saving ?? false} onChanged={onChanged}><p id="grid">grid</p></BudgetsAssistant>
  );
  await act(async () => { root!.render(element(over)); });
  const button = (text: string) => [...host.querySelectorAll('button')].find(b => b.textContent === text)!;
  const click = (text: string) => act(async () => { button(text).click(); });
  const say = (text: string) => act(async () => {
    const box = host.querySelector('textarea[aria-label="Message"]') as HTMLTextAreaElement;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, text);
    box.dispatchEvent(new Event('input', { bubbles: true }));
    box.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
  const rerender = (o: typeof over) => act(async () => { root!.render(element(o)); });
  return { host, button, click, say, rerender, onChanged };
}

describe('BudgetsAssistant', () => {
  it('shows a proposal above the page, outside the chat panel, with the page below it', async () => {
    const { host } = await show();
    const card = host.querySelector('.chat-proposal')!;
    expect(card.textContent).toContain('Proposed budget changes: 1');
    expect(card.closest('aside')).toBeNull();
    expect(card.compareDocumentPosition(host.querySelector('#grid')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(host.querySelector('aside[aria-label="Budget assistant"]')).not.toBeNull();
  });

  it('applies on Apply or "yes", then has the budget read again', async () => {
    for (const how of ['button', 'yes'] as const) {
      const { click, say, onChanged, host } = await show();
      if (how === 'button') await click('Apply');
      else await say('yes');
      expect(chat.apply).toHaveBeenLastCalledWith('p', 'chat-1');
      expect(onChanged).toHaveBeenCalled();
      expect(host.textContent).toContain('Applied: 0 created, 1 updated, 0 archived.');
      expect(host.textContent).not.toContain('Open Budgets');
      act(() => root!.unmount()); root = null; document.body.innerHTML = '';
    }
    expect(chat.apply).toHaveBeenCalledTimes(2);
  });

  it('says when an edit on the page has overtaken the proposal, and will not apply it', async () => {
    const { host, button, say, rerender } = await show();
    expect(button('Apply').disabled).toBe(false);
    await rerender({ rent: 210000 });
    expect(host.textContent).toContain('Rent in');
    expect(host.textContent).toContain('Ask for a new proposal.');
    expect(button('Apply').disabled).toBe(true);
    await say('yes');
    expect(chat.apply).not.toHaveBeenCalled();
    expect(chat.send).toHaveBeenCalledWith('yes');
  });

  it('waits for an edit still being saved', async () => {
    const { host, button } = await show({ saving: true });
    expect(button('Apply').disabled).toBe(true);
    expect(host.textContent).toContain('still saving');
  });

  it('gives "yes" to the assistant when two proposals wait', async () => {
    chat.rules.mockImplementation(async () => ({ id: 'q', expiresAt: '', changes: [{ action: 'add', match: { payee: 'x' }, category: 'Rent', was: null, affects: 1 }] }));
    const { say, host } = await show();
    expect(host.querySelector('aside')!.textContent).toContain('Proposed rule changes: 1');
    await say('yes');
    expect(chat.apply).not.toHaveBeenCalled();
    expect(chat.send).toHaveBeenCalledWith('yes');
  });

  it('shows proposed comments in the panel and adds them on "yes", then has the budget read again', async () => {
    chat.budget.mockImplementation(async () => ({ proposal: null, projection: null }));
    chat.comments.mockImplementation(async () => ({ id: 'n', expiresAt: '', changes: [{ categoryId: 'r', category: 'Rent', month: null, text: 'Goes up in May' }] }));
    const { say, host, onChanged } = await show();
    expect(host.querySelector('aside')!.textContent).toContain('Proposed budget comments: 1');
    expect(chat.addComments).not.toHaveBeenCalled();
    await say('yes');
    expect(chat.addComments).toHaveBeenCalledWith('n', 'chat-1');
    expect(onChanged).toHaveBeenCalled();
    expect(host.textContent).toContain('Added 1 comment.');
  });

  it('on a phone, points to a proposal the panel covers and does not take "yes" for it', async () => {
    const real = window.matchMedia;
    window.matchMedia = ((query: string) => ({ matches: query === '(max-width: 900px)' })) as never;
    try {
      const { host, click, say } = await show();
      expect(host.querySelector('aside')).toBeNull();                 // not opened where it would cover the page
      expect(host.querySelector('.chat-proposal')).not.toBeNull();
      await click('Ask the budget assistant');
      expect(host.querySelector('aside')!.textContent).toContain('waiting on the page');
      await say('yes');
      expect(chat.apply).not.toHaveBeenCalled();
      expect(chat.send).toHaveBeenCalledWith('yes');
      await click('Show them');
      expect(host.querySelector('aside')!.hidden).toBe(true);
    } finally {
      window.matchMedia = real;
    }
  });

  it('can be hidden and brought back without losing the proposal', async () => {
    const { host, click } = await show();
    await click('Hide');
    expect(host.querySelector('aside')!.hidden).toBe(true);
    expect(host.querySelector('.chat-proposal')).not.toBeNull();
    await click('Ask the budget assistant');
    expect(host.querySelector('aside')!.hidden).toBe(false);
  });
});

describe('staleFigures', () => {
  const row = (over: Partial<Proposal['rows'][number]>): Proposal => ({ id: 'p', expiresAt: '', rows: [{ ...proposal.rows[0]!, ...over }] });
  it('is quiet while the budget matches, and about months and cleared amounts it cannot judge', () => {
    expect(staleFigures(proposal, plan(200000))).toBeNull();
    expect(staleFigures(row({ amounts: [{ month: '2040-01', cents: 1, was: 5 }, { month: '2031-03', cents: null, was: 5 }] }), plan(1))).toBeNull();
    expect(staleFigures(row({ action: 'create', name: 'Gifts', amounts: [] }), plan(1))).toBeNull();
    expect(staleFigures(row({ renameFrom: 'rent', name: 'Housing', amounts: [] }), plan(1))).toBeNull();
  });
  it('names what changed: an amount, a type, a category gone or newly there', () => {
    expect(staleFigures(proposal, plan(null))).toMatch(/^Rent in .*2031.* has changed/);
    expect(staleFigures(row({ previousKind: 'income' }), plan(200000))).toMatch(/^Rent has changed/);
    expect(staleFigures(row({ name: 'Gone' }), plan(200000))).toMatch(/^Gone has changed/);
    expect(staleFigures(row({ action: 'create', name: 'RENT' }), plan(200000))).toContain('now exists');
  });
});
