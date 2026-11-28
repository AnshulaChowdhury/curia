// @vitest-environment happy-dom
// The assistant beside the rules, used as a person uses it: asking for rules, reading the card, approving.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { RuleProposalCard } from './RuleProposalCard.js';
import { RulesChat, RULES_REQUEST } from './BudgetChat.js';
import type { RuleProposal } from './rule-proposal-client.js';
import { RulesEditor } from '../BudgetRulesPage.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const chat = vi.hoisted(() => ({
  send: vi.fn(async () => {}),
  look: vi.fn(async (): Promise<unknown> => null), apply: vi.fn(async () => ({ rules: 1, changed: 4 })), discard: vi.fn(async () => {}),
}));
vi.mock('./useChatSession.js', () => ({
  useChatSession: () => ({ messages: [], sending: false, work: null, hasMore: false, loadingHistory: false, send: chat.send, loadMore: async () => {}, conversationId: 'chat-1', ready: true, ensureConversationId: () => 'chat-1' }),
}));
vi.mock('./rule-proposal-client.js', async original => ({
  ...(await original<typeof import('./rule-proposal-client.js')>()),
  ruleProposalClient: { pending: chat.look, apply: chat.apply, discard: chat.discard },
}));

const proposal: RuleProposal = { id: 'p', expiresAt: '', changes: [
  { action: 'add', match: { payee: '<i>shop</i>', direction: 'out' }, category: 'Food', was: null, affects: 1 },
  { action: 'change', match: { contains: 'cinema' }, category: 'Fun', was: 'Food', affects: 4 },
  { action: 'remove', match: { payee: 'old' }, category: null, was: 'Food', affects: 0 },
] };

let root: Root | null = null;
beforeEach(() => { vi.clearAllMocks(); chat.look.mockImplementation(async () => null); });
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ''; });
async function show(element: ReactElement) {
  const host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => { root!.render(element); });
  const button = (text: string) => [...host.querySelectorAll('button')].find(b => b.textContent === text)!;
  const click = (text: string) => act(async () => { button(text).click(); });
  const say = (text: string) => act(async () => {
    const box = host.querySelector('textarea[aria-label="Message"]') as HTMLTextAreaElement;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, text);
    box.dispatchEvent(new Event('input', { bubbles: true }));
    box.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
  return { host, button, click, say };
}
const nothing = () => {};

describe('RuleProposalCard', () => {
  it('says what each change does and how much it affects, as text', async () => {
    const { host } = await show(<RuleProposalCard proposal={proposal} outcome={null} error={null} busy={false} onApply={nothing} onDiscard={nothing} onDismiss={nothing} />);
    expect(host.querySelector('i')).toBeNull();
    expect([...host.querySelectorAll('li')].map(li => li.textContent)).toEqual([
      'New Merchant “<i>shop</i>”, money out → Food · 1 transaction',
      'Change Merchants containing “cinema” → Fun (was Food) · 4 transactions',
      'Remove Merchant “old” no longer goes to Food · 0 transactions',
    ]);
  });
});

describe('RulesChat', () => {
  it('asks for rules from a button', async () => {
    const { click } = await show(<RulesChat blocked={null} onApplied={nothing} onClose={nothing} />);
    await click('Suggest rules from my transactions');
    expect(chat.send).toHaveBeenCalledWith(RULES_REQUEST);
  });

  it('applies the waiting proposal on Apply, tells the page, and says what happened', async () => {
    chat.look.mockImplementation(async () => proposal);
    const onApplied = vi.fn();
    const { host, click } = await show(<RulesChat blocked={null} onApplied={onApplied} onClose={nothing} />);
    await click('Apply');
    expect(chat.apply).toHaveBeenCalledWith('p', 'chat-1');
    expect(onApplied).toHaveBeenCalledOnce();
    expect(host.textContent).toContain('Saved 1 rule change. 4 transactions re-categorised.');
  });

  it('takes "yes" as approval, and anything else as a message', async () => {
    chat.look.mockImplementation(async () => proposal);
    const { say } = await show(<RulesChat blocked={null} onApplied={nothing} onClose={nothing} />);
    await say('why the cinema?');
    expect(chat.send).toHaveBeenCalledWith('why the cinema?');
    expect(chat.apply).not.toHaveBeenCalled();
    await say('yes');
    expect(chat.apply).toHaveBeenCalledOnce();
  });

  it('does not apply over unsaved edits, by button or by "yes"', async () => {
    chat.look.mockImplementation(async () => proposal);
    const { host, button, say } = await show(<RulesChat blocked="Save or undo your edits to the rules first." onApplied={nothing} onClose={nothing} />);
    expect(button('Apply').disabled).toBe(true);
    expect(host.textContent).toContain('Save or undo your edits');
    await say('yes');
    expect(chat.apply).not.toHaveBeenCalled();
    expect(chat.send).toHaveBeenCalledWith('yes');
  });
});

describe('RulesEditor beside the assistant', () => {
  it('reads the rules again when they change elsewhere, and says when there are unsaved edits', async () => {
    let text = 'rules: []\n';
    const client = { loadRules: vi.fn(async () => ({ state: 'ok' as const, data: { yaml: text } })), saveRules: vi.fn(async () => ({ changed: 0 })) };
    const onDirty = vi.fn();
    const { host } = await show(<RulesEditor client={client} version={0} onDirty={onDirty} />);
    expect(onDirty).toHaveBeenLastCalledWith(false);
    text = 'rules:\n  - match: x\n    category: Food\n';
    await act(async () => { root!.render(<RulesEditor client={client} version={1} onDirty={onDirty} />); });
    expect(host.querySelector('textarea')!.value).toBe(text);
    await act(async () => {
      const box = host.querySelector('textarea')!;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, 'rules:\n');
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(onDirty).toHaveBeenLastCalledWith(true);
  });
});

describe('rule proposal client', () => {
  it('asks for the chat\'s proposal and answers it', async () => {
    const real = await vi.importActual<typeof import('./rule-proposal-client.js')>('./rule-proposal-client.js');
    const seen: string[] = [];
    const client = real.createRuleProposalClient(async (path, init) => { seen.push(`${init?.method ?? 'GET'} ${path} ${String(init?.body ?? '')}`.trim()); return new Response('{"proposal":null}'); });
    expect(await client.pending('c 1')).toBeNull();
    await client.apply('p', 'c 1');
    expect(seen).toEqual(['GET /api/budget/rule-proposals?conversationId=c%201', 'POST /api/budget/rule-proposals/p/apply {"conversationId":"c 1"}']);
  });
});
