// The assistant beside a page: the same conversation as the Chat page, in a panel that sits to the right of whatever
// the page shows. Shared by the budget pages and Projects; a page supplies its own cards (proposals waiting for
// approval) and, if it likes, a starter button. Hidden rather than removed when closed, so a reply still being written
// is not lost.

import { useState, type ReactNode } from 'react';
import { ChatThread } from './ChatThread.js';
import { ChatComposer } from './ChatComposer.js';
import type { useChatSession } from './useChatSession.js';
import '../../styles/side-chat.css';

/** Open from the start only where there is room beside the page; on a phone it would cover it. */
export const opensByDefault = (): boolean => window.matchMedia?.('(min-width: 1200px)').matches ?? true;

export interface SidePanel {
  open: boolean;
  /** Opened at least once: a closed panel that was started stays mounted, hidden. */
  started: boolean;
  show: () => void;
  hide: () => void;
}

const storageKey = (name: string) => `side-chat:${name}`;

/** The owner's last choice for this panel in this tab, or null when there is none (or storage is unavailable). */
function remembered(name: string | undefined): boolean | null {
  if (!name) return null;
  try {
    const value = window.sessionStorage.getItem(storageKey(name));
    return value === 'open' ? true : value === 'closed' ? false : null;
  } catch (err) {
    console.error('[SideChat] could not read whether the panel was open:', err);
    return null;
  }
}

function remember(name: string | undefined, open: boolean): void {
  if (!name) return;
  try {
    window.sessionStorage.setItem(storageKey(name), open ? 'open' : 'closed');
  } catch (err) {
    console.error('[SideChat] could not record whether the panel was open:', err);
  }
}

/**
 * Whether the panel is open, and whether it has been started. With `rememberAs`, opening or hiding it is remembered for
 * the browser tab, so a section whose tabs are separate pages (Projects) keeps the panel as the owner left it.
 */
export function useSidePanel(rememberAs?: string): SidePanel {
  const [open, setOpen] = useState(() => remembered(rememberAs) ?? opensByDefault());
  const [started, setStarted] = useState(open);
  return {
    open,
    started,
    show: () => { setStarted(true); setOpen(true); remember(rememberAs, true); },
    hide: () => { setOpen(false); remember(rememberAs, false); },
  };
}

/** The panel's contents: heading, thread, whatever cards wait, and the message box. */
export function SideChatPanel({ session, title, cards, starter, onSay, onClose }: {
  session: ReturnType<typeof useChatSession>;
  title: string;
  cards?: ReactNode;
  /** A button that sends a ready-made request. */
  starter?: ReactNode;
  onSay: (text: string) => void;
  onClose: () => void;
}) {
  const { messages, sending, work, hasMore, loadingHistory, loadMore } = session;
  return (
    <>
      <div className="side-chat-head">
        <h2 className="dash-card-title">{title}</h2>
        <button type="button" className="btn btn-secondary btn-sm" onClick={onClose}>Hide</button>
      </div>
      <ChatThread messages={messages} hasMore={hasMore} loadingHistory={loadingHistory} loadMore={loadMore} work={work} />
      {cards && <div className="side-chat-cards">{cards}</div>}
      <div className="chat-input-area">
        {starter}
        <ChatComposer disabled={sending} onSend={onSay} />
      </div>
    </>
  );
}

/**
 * A page with the assistant beside it. `chat` is what goes in the panel, usually a SideChatPanel; it is mounted only once
 * the panel has been opened, so a page whose panel stays closed opens no chat connection.
 */
export function SideChat({ panel, title, openLabel, chat, children }: {
  panel: SidePanel;
  /** Names the panel for assistive technology; usually the SideChatPanel's title. */
  title: string;
  /** The button that opens a closed panel. */
  openLabel: string;
  chat: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className={`side-chat-split${panel.open ? '' : ' is-closed'}`}>
      <div className="side-chat-main">
        {!panel.open && (
          <button type="button" className="btn btn-primary btn-sm side-chat-open" onClick={panel.show}>{openLabel}</button>
        )}
        {children}
      </div>
      {panel.started && (
        <aside className="chat-page side-chat" aria-label={title} hidden={!panel.open}>
          {chat}
        </aside>
      )}
    </div>
  );
}
