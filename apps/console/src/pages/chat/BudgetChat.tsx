// The assistant beside a budget page: the same conversation as the Chat page, with the cards for what it proposes.
// Hidden rather than removed when closed, so a reply still being written is not lost.

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ChatThread } from './ChatThread.js';
import { ChatComposer } from './ChatComposer.js';
import { useChatSession } from './useChatSession.js';
import { isApproval, useBudgetProposal } from './useBudgetProposal.js';
import { ProposalCard } from './ProposalCard.js';
import { staleFigures } from './stale-figures.js';
import type { BudgetPlan } from '../budget-utils.js';
import { useRuleProposal } from './useRuleProposal.js';
import { RuleProposalCard } from './RuleProposalCard.js';
import { useCommentProposal } from './useCommentProposal.js';
import { CommentProposalCard } from './CommentProposalCard.js';
import { useSplitProposal } from './useSplitProposal.js';
import { SplitProposalCard } from './SplitProposalCard.js';

export const RULES_REQUEST = 'Look at my budget transactions that no categorisation rule covers and propose rules for them.';

/** Open from the start only where there is room beside the page; on a phone it would cover it. */
export const opensByDefault = (): boolean => window.matchMedia?.('(min-width: 1200px)').matches ?? true;

/** The panel itself: heading, thread, whatever cards wait, and the message box. */
export function ChatPanel({ session, cards, starter, onSay, onClose }: {
  session: ReturnType<typeof useChatSession>;
  cards?: ReactNode;
  /** A button that sends a ready-made request. */
  starter?: ReactNode;
  onSay: (text: string) => void;
  onClose: () => void;
}) {
  const { messages, sending, work, hasMore, loadingHistory, loadMore } = session;
  return (
    <>
      <div className="bud-chat-head">
        <h2 className="dash-card-title">Budget assistant</h2>
        <button type="button" className="btn btn-secondary btn-sm" onClick={onClose}>Hide</button>
      </div>
      <ChatThread messages={messages} hasMore={hasMore} loadingHistory={loadingHistory} loadMore={loadMore} work={work} />
      {cards && <div className="bud-chat-cards">{cards}</div>}
      <div className="chat-input-area">
        {starter}
        <ChatComposer disabled={sending} onSend={onSay} />
      </div>
    </>
  );
}

/** Whether the panel is open, and whether it has been started: a closed one that was started stays, hidden. */
export function useChatPanel() {
  const [open, setOpen] = useState(opensByDefault);
  const [started, setStarted] = useState(open);
  return { open, started, show: () => { setStarted(true); setOpen(true); }, hide: () => setOpen(false) };
}

/** "yes" approves the one proposal that can be applied; with none or several it is just a message to the assistant. */
function approveOrSend(text: string, ready: Array<() => Promise<void>>, send: (text: string) => Promise<void>) {
  if (ready.length === 1 && isApproval(text)) void ready[0]!();
  else void send(text);
}

export function RulesChat({ blocked, onApplied, onClose }: {
  /** Why a proposal cannot be applied yet, if it cannot. */
  blocked: string | null;
  onApplied: () => void;
  onClose: () => void;
}) {
  const session = useChatSession();
  const { sending, work, send, conversationId } = session;
  // Looked up when the work ends, not when the message box unlocks: a slow turn does those at different times.
  const rules = useRuleProposal(conversationId, work !== null, onApplied);
  return (
    <ChatPanel session={session} onClose={onClose}
      onSay={text => approveOrSend(text, rules.proposal && !blocked ? [rules.apply] : [], send)}
      cards={(
        <RuleProposalCard proposal={rules.proposal} outcome={rules.outcome} error={rules.error} busy={rules.busy} blocked={rules.proposal ? blocked : null}
          onApply={() => void rules.apply()} onDiscard={() => void rules.discard()} onDismiss={rules.dismiss} />
      )}
      starter={!rules.proposal && (
        <button type="button" className="btn btn-secondary btn-sm bud-chat-start" disabled={sending || work !== null} onClick={() => void send(RULES_REQUEST)}>
          Suggest rules from my transactions
        </button>
      )} />
  );
}

/** The Budgets page with the assistant beside it. Everything the assistant proposes waits on a card in its panel. */
export function BudgetsAssistant({ plan, saving, onChanged, children }: {
  /** The budget on screen, to tell when a waiting proposal no longer fits it. */
  plan: BudgetPlan;
  /** An edit on the page is still being saved. */
  saving: boolean;
  /** The budget was changed by an approval, or a new proposal arrived: read it again. */
  onChanged: () => void;
  children: ReactNode;
}) {
  const panel = useChatPanel();
  const session = useChatSession();
  const { work, send, conversationId } = session;
  const changes = useBudgetProposal(conversationId, work !== null, onChanged);
  const rules = useRuleProposal(conversationId, work !== null, onChanged);
  const notes = useCommentProposal(conversationId, work !== null, onChanged, changes.proposal?.id);
  const splits = useSplitProposal(conversationId, work !== null, onChanged);

  // A proposal is compared with the budget as it stands now, not as last read.
  const proposed = changes.proposal?.id;
  const seen = useRef(proposed);
  useEffect(() => {
    if (proposed && seen.current !== proposed) onChanged();
    seen.current = proposed;
  }, [proposed, onChanged]);

  const stale = changes.proposal ? staleFigures(changes.proposal, plan) : null;
  const waits = stale ?? (saving ? 'Your last edit is still saving.' : null);
  const say = (text: string) => approveOrSend(text, [
    ...(changes.proposal && !waits ? [changes.apply] : []), ...(rules.proposal ? [rules.apply] : []), ...(notes.proposal && !notes.blocked ? [notes.apply] : []),
    ...(splits.proposal ? [splits.apply] : []),
  ], send);

  // What there is to show: a card that waits, or the word on one just decided.
  const shown = [changes, rules, notes, splits].some(c => c.proposal || c.outcome || c.error);
  const waiting = [changes, rules, notes, splits].some(c => c.proposal);

  return (
    <div className={`bud-rules-split${panel.open ? '' : ' is-closed'}`}>
      <div className="bud-rules-main">
        {!panel.open && (
          <button type="button" className="btn btn-primary btn-sm bud-chat-open" onClick={panel.show}>
            {waiting ? 'Review proposed changes' : 'Ask the budget assistant'}
          </button>
        )}
        {children}
      </div>
      {panel.started && (
        <aside className="chat-page bud-chat" aria-label="Budget assistant" hidden={!panel.open}>
          <ChatPanel session={session} onSay={say} onClose={panel.hide}
            cards={shown ? (
              <>
                <ProposalCard here categories={changes.categories} onCategory={changes.recategorise} proposal={changes.proposal} projection={changes.projection} outcome={changes.outcome} error={changes.error} busy={changes.busy}
                  invalid={changes.invalid} blocked={changes.proposal ? waits : null} onType={changes.retype} onEdit={changes.edit} onBad={changes.markCell}
                  onApply={() => void changes.apply()} onDiscard={() => void changes.discard()} onDismiss={changes.dismiss} />
                <RuleProposalCard proposal={rules.proposal} outcome={rules.outcome} error={rules.error} busy={rules.busy}
                  onApply={() => void rules.apply()} onDiscard={() => void rules.discard()} onDismiss={rules.dismiss} />
                <CommentProposalCard categories={notes.categories} onCategory={notes.recategorise} proposal={notes.proposal} outcome={notes.outcome} error={notes.error} busy={notes.busy} blocked={notes.blocked}
                  onApply={() => void notes.apply()} onDiscard={() => void notes.discard()} onDismiss={notes.dismiss} />
                <SplitProposalCard proposal={splits.proposal} outcome={splits.outcome} error={splits.error} busy={splits.busy}
                  onApply={() => void splits.apply()} onDiscard={() => void splits.discard()} onDismiss={splits.dismiss} />
              </>
            ) : undefined} />
        </aside>
      )}
    </div>
  );
}
