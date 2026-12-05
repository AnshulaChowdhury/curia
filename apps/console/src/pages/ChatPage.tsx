import { useState, useEffect } from 'react';
import { MobileMenuContext } from '../context/MobileMenu.js';
import { Sidebar } from '../components/Sidebar.js';
import { Topbar } from '../components/Topbar.js';
import { MoonrayRings } from '../components/MoonrayRings.js';
import { useTheme } from '../hooks/useTheme.js';
import { ChatThread } from './chat/ChatThread.js';
import { ChatComposer } from './chat/ChatComposer.js';
import { useChatSession } from './chat/useChatSession.js';
import { useVoiceCall } from './chat/useVoiceCall.js';
import { VoiceCallBar } from './chat/VoiceCallBar.js';
import { useHandedOffQuestion } from './chat/ask-handoff.js';
import { loadedAsChatPage, useChatSheet } from './chat/useChatSheet.js';
import { AttachButton, FilesBar, SheetBar, SheetSide } from './chat/ChatSheet.js';
import { useChatFiles } from './chat/useChatFiles.js';
import { isApproval, useBudgetProposal } from './chat/useBudgetProposal.js';
import { ProposalCard } from './chat/ProposalCard.js';
import { useRuleProposal } from './chat/useRuleProposal.js';
import { RuleProposalCard } from './chat/RuleProposalCard.js';
import { useCommentProposal } from './chat/useCommentProposal.js';
import { CommentProposalCard } from './chat/CommentProposalCard.js';
import { useSplitProposal } from './chat/useSplitProposal.js';
import { useVentureProposal } from './chat/useVentureProposal.js';
import { VentureProposalCard } from './chat/VentureProposalCard.js';
import { SplitProposalCard } from './chat/SplitProposalCard.js';

export default function ChatPage() {
  const [theme, setTheme] = useTheme();
  const [mobileOpen, setMobileOpen] = useState(false);
  const { messages, sending, work, hasMore, loadingHistory, send, loadMore, conversationId, ready, ensureConversationId } = useChatSession();
  const attachment = useChatSheet(conversationId, ensureConversationId);
  const files = useChatFiles(conversationId, ensureConversationId, attachment);
  const [sheetOpen, setSheetOpen] = useState(true);
  const framing = loadedAsChatPage(performance.getEntriesByType('navigation')[0]?.name);
  const askedToAttach = new URLSearchParams(window.location.search).has('attach');
  const shown = attachment.sheet ?? attachment.leaving;
  const voiceCall = useVoiceCall();
  useHandedOffQuestion(send);
  // Looked up when the work ends, not when the message box unlocks: a slow turn does those at different times.
  const changes = useBudgetProposal(conversationId, work !== null);
  const rules = useRuleProposal(conversationId, work !== null);
  const notes = useCommentProposal(conversationId, work !== null, undefined, changes.proposal?.id);
  const splits = useSplitProposal(conversationId, work !== null);
  const plan = useVentureProposal(conversationId, work !== null);
  // "yes" while one proposal is on screen approves it here, without going through the assistant. With more on screen it
  // would be a guess which was meant, so the assistant gets it.
  // A plan proposal with choices still open is never applied by "yes", and while it waits a "yes" is not taken as meant
  // for another card either.
  const say = (text: string) => {
    const waiting = [...(changes.proposal ? [changes.apply] : []), ...(rules.proposal ? [rules.apply] : []), ...(notes.proposal && !notes.blocked ? [notes.apply] : []),
      ...(splits.proposal ? [splits.apply] : []), ...(plan.proposal ? [plan.apply] : [])];
    if (waiting.length === 1 && isApproval(text) && !(plan.proposal && (plan.blocked || plan.calibrationOff > 0))) void waiting[0]!(); else send(text);
  };

  useEffect(() => {
    if (mobileOpen) {
      document.documentElement.dataset['mobileSidebar'] = 'open';
    } else {
      delete document.documentElement.dataset['mobileSidebar'];
    }
    return () => { delete document.documentElement.dataset['mobileSidebar']; };
  }, [mobileOpen]);

  return (
    <MobileMenuContext.Provider value={{ open: mobileOpen, setOpen: setMobileOpen }}>
      <div className="app-root">
        <Sidebar activeView="chat" theme={theme} onThemeChange={setTheme} />
        <main className="main">
          <Topbar crumb="Moonray Ventures OS" title="Chat" />
          <div className={`chat-split${framing && attachment.sheet && sheetOpen ? ' has-sheet' : ''}`}>
            <div className="chat-page">
              <MoonrayRings />
              <ChatThread
                messages={messages}
                hasMore={hasMore}
                loadingHistory={loadingHistory}
                loadMore={loadMore}
                work={work}
              />
              <div className="chat-input-area">
                <VoiceCallBar {...voiceCall} />
                <ProposalCard categories={changes.categories} onCategory={changes.recategorise} proposal={changes.proposal} projection={changes.projection} onType={changes.retype} outcome={changes.outcome} error={changes.error} busy={changes.busy}
                  invalid={changes.invalid} onEdit={changes.edit} onBad={changes.markCell}
                  onApply={() => void changes.apply()} onDiscard={() => void changes.discard()} onDismiss={changes.dismiss} />
                <RuleProposalCard proposal={rules.proposal} outcome={rules.outcome} error={rules.error} busy={rules.busy}
                  onApply={() => void rules.apply()} onDiscard={() => void rules.discard()} onDismiss={rules.dismiss} />
                <CommentProposalCard categories={notes.categories} onCategory={notes.recategorise} proposal={notes.proposal} outcome={notes.outcome} error={notes.error} busy={notes.busy} blocked={notes.blocked}
                  onApply={() => void notes.apply()} onDiscard={() => void notes.discard()} onDismiss={notes.dismiss} />
                <SplitProposalCard proposal={splits.proposal} outcome={splits.outcome} error={splits.error} busy={splits.busy}
                  onApply={() => void splits.apply()} onDiscard={() => void splits.discard()} onDismiss={splits.dismiss} />
                <VentureProposalCard proposal={plan.proposal} outcome={plan.outcome} error={plan.error} busy={plan.busy} blocked={plan.blocked} calibrationOff={plan.calibrationOff} note={plan.note}
                  onApply={() => void plan.apply()} onDiscard={() => void plan.discard()} onDismiss={plan.dismiss}
                  onRevise={r => void plan.revise(r)} onSaveFiles={() => void plan.saveFiles()} />
                <FilesBar files={files.files} busy={files.busy} error={files.error} onDetach={id => void files.detach(id)} onDismiss={files.dismissError} />
                <SheetBar sheet={attachment.sheet} ready={framing} open={sheetOpen} busy={attachment.busy} error={attachment.error}
                  hint={askedToAttach} onToggle={() => setSheetOpen(o => !o)} onDetach={() => { void attachment.detach(); void files.detachSpreadsheet(); }} />
                <ChatComposer disabled={sending} onSend={say}
                  attach={<AttachButton ready={framing} busy={files.busy || attachment.busy || !ready} onFiles={picked => { setSheetOpen(true); void files.add(picked); }} />} />
              </div>
            </div>
            {framing && shown && <SheetSide sheet={shown} hidden={!attachment.sheet || !sheetOpen} />}
          </div>
        </main>
      </div>
    </MobileMenuContext.Provider>
  );
}
