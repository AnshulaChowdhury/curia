// The assistant beside the Projects pages (SideChat): the same conversation as the Chat page. Each Projects tab is its
// own page, so whether the panel is open is remembered for the browser tab rather than reset on every tab.

import type { ReactNode } from 'react';
import { useChatSession } from './useChatSession.js';
import { SideChat, SideChatPanel, useSidePanel } from './SideChat.js';

export const PROJECTS_ASSISTANT = 'Projects assistant';

/** Mounted only once the panel is opened, so a closed panel opens no chat connection. */
function ProjectsChatPanel({ onClose }: { onClose: () => void }) {
  const session = useChatSession();
  return <SideChatPanel session={session} title={PROJECTS_ASSISTANT} onSay={text => void session.send(text)} onClose={onClose} />;
}

export function ProjectsChat({ children }: { children: ReactNode }) {
  const panel = useSidePanel('projects');
  return (
    <SideChat panel={panel} title={PROJECTS_ASSISTANT} openLabel="Ask the projects assistant" chat={<ProjectsChatPanel onClose={panel.hide} />}>
      {children}
    </SideChat>
  );
}
