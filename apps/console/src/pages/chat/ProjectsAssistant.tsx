// The assistant beside the Projects pages (SideChat): the same conversation as the Chat page, with a card for what the
// Project Manager proposes. Every message names the business on screen, so "this business" means the one the owner is
// looking at. Each Projects tab is its own page, so whether the panel is open is remembered for the browser tab.

import { useState, type ReactNode } from 'react';
import { approveOrSend } from './BudgetChat.js';
import { SideChat, SideChatPanel, useSidePanel } from './SideChat.js';
import { useChatSession } from './useChatSession.js';
import { useVentureProposal } from './useVentureProposal.js';
import { VentureProposalCard } from './VentureProposalCard.js';

export const PROJECTS_ASSISTANT = 'Projects assistant';

/**
 * What the assistant is told about the page, ahead of the owner's words: the business by name, so a reply can name it,
 * and by id, for the tools. The chat hides this line (withoutPageNote), so the owner sees only what they wrote.
 */
export const onScreen = (nodeId: string | undefined, name?: string | null): string => {
  if (!nodeId) return '[On the Projects page, no business chosen]\n';
  // One line, and no bracket that would end the note early: the name was typed by the owner.
  const named = name ? name.replace(/[\]\r\n]+/g, ' ').replace(/\s+/g, ' ').trim() : '';
  return named ? `[On the Projects page, business "${named}", id ${nodeId}]\n` : `[On the Projects page, business id ${nodeId}]\n`;
};

export function ProjectsAssistant({ nodeId, name, children }: { nodeId?: string; name?: string | null; children: (version: number) => ReactNode }) {
  const panel = useSidePanel('projects');
  // Held here, not inside the panel: a proposal waiting in the chat shows on the closed panel's button too.
  const session = useChatSession();
  const { work, send, conversationId } = session;
  // The pages read their data when they open: a new version opens them again after changes were made.
  const [version, setVersion] = useState(0);
  const plan = useVentureProposal(conversationId, work !== null, () => setVersion(v => v + 1));
  const say = (text: string) => approveOrSend(text, plan.proposal && !plan.blocked && plan.calibrationOff === 0 ? [plan.apply] : [], t => send(`${onScreen(nodeId, name)}${t}`));
  const shown = plan.proposal !== null || plan.outcome !== null || plan.error !== null || plan.note !== null;

  return (
    <SideChat panel={panel} title={PROJECTS_ASSISTANT} openLabel={plan.proposal ? 'Review proposed changes' : 'Ask the projects assistant'}
      chat={(
        <SideChatPanel session={session} title={PROJECTS_ASSISTANT} onSay={say} onClose={panel.hide}
          cards={shown ? (
            <VentureProposalCard proposal={plan.proposal} outcome={plan.outcome} error={plan.error} busy={plan.busy} blocked={plan.blocked} calibrationOff={plan.calibrationOff} note={plan.note}
              onApply={() => void plan.apply()} onDiscard={() => void plan.discard()} onDismiss={plan.dismiss}
              onRevise={r => void plan.revise(r)} onSaveFiles={() => void plan.saveFiles()} />
          ) : undefined} />
      )}>
      {children(version)}
    </SideChat>
  );
}
