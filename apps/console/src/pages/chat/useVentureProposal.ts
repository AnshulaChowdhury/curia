// The plan changes waiting in this chat. Looked up when the chat opens and after each reply, which is when one can appear.
// The owner can untick, edit and settle items before applying; each revision is checked by the server before it is kept.

import { useCallback, useEffect, useState } from 'react';
import { ventureProposalClient, type Revision, type VentureProposal } from './venture-proposal-client.js';

type Client = Pick<typeof ventureProposalClient, 'pending' | 'apply' | 'discard'> & Partial<Pick<typeof ventureProposalClient, 'revise' | 'saveFiles'>>;

export interface VentureProposalState {
  proposal: VentureProposal | null;
  outcome: string | null;
  error: string | null;
  /** A note about the last revision, e.g. what else was unticked with a goal. */
  note: string | null;
  busy: boolean;
  /** Apply waits while the files disagree on something the owner has not chosen. */
  blocked: string | null;
  /** Totals of an uploaded pro forma the proposed one does not reproduce: Apply says so, and a bare "yes" will not apply it. */
  calibrationOff: number;
  apply: () => Promise<void>;
  discard: () => Promise<void>;
  revise: (revision: Revision) => Promise<void>;
  saveFiles: () => Promise<void>;
  dismiss: () => void;
}

export function useVentureProposal(conversationId: string | null, replying: boolean, onApplied?: () => void, client: Client = ventureProposalClient): VentureProposalState {
  const [proposal, setProposal] = useState<VentureProposal | null>(null);
  const [outcome, setOutcome] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const look = useCallback(async () => {
    if (!conversationId) return;
    try {
      const found = await client.pending(conversationId);
      setProposal(prev => {
        // A new proposal replaced the one on screen: what was unticked or chosen there does not carry over.
        if (prev && found && prev.id !== found.id) setNote('The Project Manager sent a revised proposal. Earlier unticks and choices were reset.');
        return found;
      });
      if (found) setOutcome(null);
    } catch (err) {
      // Not the owner, or Projects is unreachable: there is simply no card.
      console.error('venture proposal lookup failed', err);
    }
  }, [conversationId, client]);
  useEffect(() => { if (!replying) void look(); }, [replying, look]);

  async function decide(approve: boolean) {
    if (!proposal || !conversationId || busy) return;
    setBusy(true); setError(null); setNote(null);
    try {
      if (approve) {
        const done = await client.apply(proposal.id, conversationId);
        const files = done.filed ? ` Kept ${done.filed} file${done.filed === 1 ? '' : 's'} with it.` : '';
        setOutcome(`Made ${done.applied} change${done.applied === 1 ? '' : 's'} to ${done.business}.${files}`);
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

  async function revise(revision: Revision) {
    if (!proposal || !conversationId || busy || !client.revise) return;
    setBusy(true); setError(null); setNote(null);
    try {
      const done = await client.revise(proposal.id, conversationId, revision);
      setProposal(done.proposal);
      if (done.alsoUnticked.length) {
        setNote(`Also unticked ${done.alsoUnticked.length} item${done.alsoUnticked.length === 1 ? '' : 's'} that go${done.alsoUnticked.length === 1 ? 'es' : ''} under it.`);
      }
    } catch (err) {
      console.error('venture proposal revision failed', err);
      setError(err instanceof Error ? err.message : 'Something went wrong.');
    }
    setBusy(false);
  }

  async function saveFiles() {
    if (!proposal || !conversationId || busy || !client.saveFiles) return;
    setBusy(true); setError(null); setNote(null);
    try {
      const done = await client.saveFiles(proposal.id, conversationId);
      setNote(done.filed
        ? `Kept ${done.filed} file${done.filed === 1 ? '' : 's'} with ${done.business}. Nothing else was changed.`
        : `${done.business} already keeps ${done.alreadyThere === 1 ? 'that file' : 'these files'}.`);
    } catch (err) {
      console.error('venture proposal files could not be kept', err);
      setError(err instanceof Error ? err.message : 'Something went wrong.');
    }
    setBusy(false);
  }

  const open = proposal?.openChoices ?? 0;
  const blocked = open > 0 ? `${open} left to decide` : null;
  const calibrationOff = (proposal?.changes ?? []).reduce((n, c) => n + (c.excluded ? 0 : c.calibration?.off ?? 0), 0);
  return {
    proposal, outcome, error, note, busy, blocked, calibrationOff,
    apply: () => decide(true), discard: () => decide(false), revise, saveFiles,
    dismiss: () => { setOutcome(null); setError(null); setNote(null); },
  };
}
