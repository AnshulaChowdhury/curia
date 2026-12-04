// @vitest-environment happy-dom
// The projects assistant's card, used as the owner uses it: reading what is proposed, approving, discarding, and a failure.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { useVentureProposal } from './useVentureProposal.js';
import { VentureProposalCard } from './VentureProposalCard.js';
import { onScreen } from './ProjectsAssistant.js';
import type { VentureProposal } from './venture-proposal-client.js';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const proposal: VentureProposal = {
  id: 'p1', nodeId: 'n1', business: 'Acme Works', summary: 'A first quarter', expiresAt: '',
  changes: [
    { kind: 'rock', title: 'Launch the price list', detail: 'owner, quarter from 2027-01-01' },
    { kind: 'todo', title: 'Book the printer', detail: 'owner, due in a week' },
  ],
};

let root: Root | null = null;
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ''; });

function Harness({ client, onApplied }: { client: Parameters<typeof useVentureProposal>[3]; onApplied: () => void }) {
  const plan = useVentureProposal('chat-1', false, onApplied, client);
  return <VentureProposalCard proposal={plan.proposal} outcome={plan.outcome} error={plan.error} busy={plan.busy} onApply={() => void plan.apply()} onDiscard={() => void plan.discard()} onDismiss={plan.dismiss} />;
}

async function show(client: NonNullable<Parameters<typeof useVentureProposal>[3]>) {
  const onApplied = vi.fn();
  const host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => { root!.render(<Harness client={client} onApplied={onApplied} />); });
  const click = (text: string) => act(async () => { [...host.querySelectorAll('button')].find(b => b.textContent === text)!.click(); });
  return { host, click, onApplied };
}

describe('the projects proposal card', () => {
  it('shows what the server stored and says nothing has changed yet', async () => {
    const { host } = await show({ pending: async () => proposal, apply: vi.fn(), discard: vi.fn() });
    expect(host.textContent).toContain('Proposed for Acme Works: 2');
    expect(host.textContent).toContain('Nothing has been changed yet');
    expect(host.textContent).toContain('Rock: Launch the price list');
    expect(host.textContent).toContain('To-do: Book the printer');
  });
  it('applies, says how many changes were made, and asks the page to read again', async () => {
    const apply = vi.fn(async () => ({ applied: 2, business: 'Acme Works' }));
    const { host, click, onApplied } = await show({ pending: async () => proposal, apply, discard: vi.fn() });
    await click('Apply');
    expect(apply).toHaveBeenCalledWith('p1', 'chat-1');
    expect(host.textContent).toContain('Made 2 changes to Acme Works.');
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
});
