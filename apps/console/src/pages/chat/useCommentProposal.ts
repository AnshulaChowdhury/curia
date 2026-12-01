// The budget comments waiting in this chat. Looked up when the chat opens and after each reply, which is when they can
// appear, and again when the budget proposal changes, which can create a category they wait for.

import { useCallback, useEffect, useRef, useState } from 'react';
import { commentProposalClient, type WaitingComments } from './comment-proposal-client.js';

export function useCommentProposal(conversationId: string | null, replying: boolean, onApplied?: () => void, budgetProposalId?: string, client = commentProposalClient) {
  const [{ proposal, categories }, setWaiting] = useState<WaitingComments>({ proposal: null, categories: [] });
  const [outcome, setOutcome] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Choices are saved one after another, and applying waits for them: false once one has failed.
  const saving = useRef<Promise<boolean>>(Promise.resolve(true));

  const look = useCallback(async () => {
    if (!conversationId) return;
    try {
      const found = await client.pending(conversationId);
      setWaiting(found);
      if (found.proposal) setOutcome(null);
    } catch (err) {
      // Not the owner, or the budget is unreachable: there is simply no card.
      console.error('budget comment proposal lookup failed', err);
    }
  }, [conversationId, client]);
  useEffect(() => { if (!replying) void look(); }, [replying, look, budgetProposalId]);

  function recategorise(index: number, categoryId: string | null) {
    if (!proposal || !conversationId) return;
    const { id } = proposal;
    saving.current = saving.current.then(async ok => {
      try {
        setWaiting(await client.setCategory(id, conversationId, index, categoryId));
        setError(null);
        return ok;
      } catch (err) {
        console.error('budget comment proposal edit failed', err);
        setError(`That change did not save. ${err instanceof Error ? err.message : ''}`);
        await look();
        return false;
      }
    });
  }

  async function decide(approve: boolean) {
    if (!proposal || !conversationId || busy) return;
    setBusy(true); setError(null);
    const saved = await saving.current;
    saving.current = Promise.resolve(true);
    // Never add a comment anywhere but where the card shows it.
    if (approve && !saved) {
      setError('A change did not save, so nothing was added. Check the categories and apply again.');
      setBusy(false);
      return;
    }
    try {
      if (approve) {
        const done = await client.apply(proposal.id, conversationId);
        setOutcome(`Added ${done.added} comment${done.added === 1 ? '' : 's'}.`);
        onApplied?.();
      } else {
        await client.discard(proposal.id, conversationId);
        setOutcome('Discarded. No comment added.');
      }
      setWaiting({ proposal: null, categories: [] });
    } catch (err) {
      console.error('budget comment proposal decision failed', err);
      setError(err instanceof Error ? err.message : 'Something went wrong.');
      await look();
    }
    setBusy(false);
  }

  /** Why the comments cannot be added yet, if they cannot. */
  const blocked = proposal?.waitingFor?.length ? `Not in the budget yet: ${proposal.waitingFor.join(', ')}. Apply the budget changes first.` : null;

  return { proposal, categories, recategorise, outcome, error, busy, blocked, apply: () => decide(true), discard: () => decide(false), dismiss: () => { setOutcome(null); setError(null); } };
}
