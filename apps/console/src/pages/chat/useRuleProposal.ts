// The rule changes waiting in this chat. Looked up when the chat opens and after each reply, which is when one can appear.

import { useCallback, useEffect, useState } from 'react';
import { ruleProposalClient, type RuleProposal } from './rule-proposal-client.js';

export function useRuleProposal(conversationId: string | null, replying: boolean, onApplied?: () => void, client = ruleProposalClient) {
  const [proposal, setProposal] = useState<RuleProposal | null>(null);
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
      console.error('budget rule proposal lookup failed', err);
    }
  }, [conversationId, client]);
  useEffect(() => { if (!replying) void look(); }, [replying, look]);

  async function decide(approve: boolean) {
    if (!proposal || !conversationId || busy) return;
    setBusy(true); setError(null);
    try {
      if (approve) {
        const done = await client.apply(proposal.id, conversationId);
        setOutcome(`Saved ${done.rules} rule change${done.rules === 1 ? '' : 's'}. ${done.changed} transaction${done.changed === 1 ? '' : 's'} re-categorised.`);
        onApplied?.();
      } else {
        await client.discard(proposal.id, conversationId);
        setOutcome('Discarded. No rule changed.');
      }
      setProposal(null);
    } catch (err) {
      console.error('budget rule proposal decision failed', err);
      setError(err instanceof Error ? err.message : 'Something went wrong.');
      await look();
    }
    setBusy(false);
  }

  return { proposal, outcome, error, busy, apply: () => decide(true), discard: () => decide(false), dismiss: () => { setOutcome(null); setError(null); } };
}
