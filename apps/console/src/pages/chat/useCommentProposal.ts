// The budget comments waiting in this chat. Looked up when the chat opens and after each reply, which is when they can appear.

import { useCallback, useEffect, useState } from 'react';
import { commentProposalClient, type CommentProposal } from './comment-proposal-client.js';

export function useCommentProposal(conversationId: string | null, replying: boolean, onApplied?: () => void, client = commentProposalClient) {
  const [proposal, setProposal] = useState<CommentProposal | null>(null);
  const [outcome, setOutcome] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const look = useCallback(async () => {
    if (!conversationId) return;
    try {
      const found = await client.pending(conversationId);
      setProposal(found);
      if (found) setOutcome(null);
    } catch (err) {
      // Not the owner, or the budget is unreachable: there is simply no card.
      console.error('budget comment proposal lookup failed', err);
    }
  }, [conversationId, client]);
  useEffect(() => { if (!replying) void look(); }, [replying, look]);

  async function decide(approve: boolean) {
    if (!proposal || !conversationId || busy) return;
    setBusy(true); setError(null);
    try {
      if (approve) {
        const done = await client.apply(proposal.id, conversationId);
        setOutcome(`Added ${done.added} comment${done.added === 1 ? '' : 's'}.`);
        onApplied?.();
      } else {
        await client.discard(proposal.id, conversationId);
        setOutcome('Discarded. No comment added.');
      }
      setProposal(null);
    } catch (err) {
      console.error('budget comment proposal decision failed', err);
      setError(err instanceof Error ? err.message : 'Something went wrong.');
      await look();
    }
    setBusy(false);
  }

  return { proposal, outcome, error, busy, apply: () => decide(true), discard: () => decide(false), dismiss: () => { setOutcome(null); setError(null); } };
}
