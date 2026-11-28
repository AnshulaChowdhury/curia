// The assistant beside a budget page: the same conversation as the Chat page, with the cards for what it proposes.
// Hidden rather than removed when closed, so a reply still being written is not lost.

import { ChatThread } from './ChatThread.js';
import { ChatComposer } from './ChatComposer.js';
import { useChatSession } from './useChatSession.js';
import { isApproval } from './useBudgetProposal.js';
import { useRuleProposal } from './useRuleProposal.js';
import { RuleProposalCard } from './RuleProposalCard.js';

export const RULES_REQUEST = 'Look at my budget transactions that no categorisation rule covers and propose rules for them.';

/** On a narrow screen the panel covers the page, so it starts closed there. */
export const opensByDefault = (): boolean => window.matchMedia?.('(min-width: 901px)').matches ?? true;

export function RulesChat({ blocked, onApplied, onClose }: {
  /** Why a proposal cannot be applied yet, if it cannot. */
  blocked: string | null;
  onApplied: () => void;
  onClose: () => void;
}) {
  const { messages, sending, work, hasMore, loadingHistory, send, loadMore, conversationId } = useChatSession();
  // Looked up when the work ends, not when the message box unlocks: a slow turn does those at different times.
  const rules = useRuleProposal(conversationId, work !== null, onApplied);
  // "yes" while a proposal is on screen approves it here, without going through the assistant.
  const say = (text: string) => {
    if (rules.proposal && !blocked && isApproval(text)) void rules.apply();
    else void send(text);
  };
  return (
    <>
      <div className="bud-chat-head">
        <h2 className="dash-card-title">Budget assistant</h2>
        <button type="button" className="btn btn-secondary btn-sm" onClick={onClose}>Hide</button>
      </div>
      <ChatThread messages={messages} hasMore={hasMore} loadingHistory={loadingHistory} loadMore={loadMore} work={work} />
      <div className="bud-chat-cards">
        <RuleProposalCard proposal={rules.proposal} outcome={rules.outcome} error={rules.error} busy={rules.busy} blocked={rules.proposal ? blocked : null}
          onApply={() => void rules.apply()} onDiscard={() => void rules.discard()} onDismiss={rules.dismiss} />
      </div>
      <div className="chat-input-area">
        {!rules.proposal && (
          <button type="button" className="btn btn-secondary btn-sm bud-chat-start" disabled={sending || work !== null} onClick={() => void send(RULES_REQUEST)}>
            Suggest rules from my transactions
          </button>
        )}
        <ChatComposer disabled={sending} onSend={say} />
      </div>
    </>
  );
}
