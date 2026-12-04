// The plan changes waiting in this chat. Looked up when the chat opens and after each reply, which is when one can appear.

import { useCallback, useEffect, useState } from 'react';
import { ventureProposalClient, type VentureProposal } from './venture-proposal-client.js';

export function useVentureProposal(conversationId: string | null, replying: boolean, onApplied?: () => void, client = ventureProposalClient) {
  const [proposal, setProposal] = useState<VentureProposal | null>(null);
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
      // Not the owner, or Projects is unreachable: there is simply no card.
      console.error('venture proposal lookup failed', err);
    }
  }, [conversationId, client]);
  useEffect(() => { if (!replying) void look(); }, [replying, look]);

  async function decide(approve: boolean) {
    if (!proposal || !conversationId || busy) return;
    setBusy(true); setError(null);
    try {
      if (approve) {
        const done = await client.apply(proposal.id, conversationId);
        setOutcome(`Made ${done.applied} change${done.applied === 1 ? '' : 's'} to ${done.business}.`);
        onApplied?.();
      } else {
        await client.discard(proposal.id, conversationId);
        setOutcome('Discarded. Nothing was changed.');
      }
      setProposal(null);
    } catch (err) {
      console.error('venture proposal decision failed', err);
      setError(err instanceof Error ? err.message : 'Something went wrong.');
      await look();
    }
    setBusy(false);
  }

  return { proposal, outcome, error, busy, apply: () => decide(true), discard: () => decide(false), dismiss: () => { setOutcome(null); setError(null); } };
}
