// @vitest-environment happy-dom
// The assistant panel beside a page, as the owner meets it: open where there is room, hidden and brought back without
// losing what it holds, and (on Projects) left as the owner left it when they move to another tab.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { act, useState, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const chat = vi.hoisted(() => ({ send: vi.fn(async () => {}), sessions: 0 }));
vi.mock('./useChatSession.js', () => ({
  useChatSession: () => {
    chat.sessions += 1;
    return { messages: [], sending: false, work: null, hasMore: false, loadingHistory: false, send: chat.send, loadMore: async () => {}, conversationId: 'chat-1', ready: true, ensureConversationId: () => 'chat-1' };
  },
}));

import { SideChat, useSidePanel } from './SideChat.js';
import { ProjectsChat, PROJECTS_ASSISTANT } from './ProjectsChat.js';

const wide = (yes: boolean) => { window.matchMedia = ((query: string) => ({ matches: yes && query === '(min-width: 1200px)' })) as never; };

let root: Root | null = null;
let host: HTMLElement;
beforeEach(() => { vi.clearAllMocks(); chat.sessions = 0; window.sessionStorage.clear(); wide(true); });
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = ''; });

function render(ui: ReactElement) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(ui));
}
const button = (label: string) => [...host.querySelectorAll('button')].find(b => b.textContent === label);
const click = (label: string) => act(() => { button(label)!.click(); });

/** A page with a panel whose contents keep their own state, to show hiding does not throw it away. */
function Page({ rememberAs }: { rememberAs?: string }) {
  const panel = useSidePanel(rememberAs);
  return (
    <SideChat panel={panel} title="Helper" openLabel="Ask the helper" chat={<Counter onClose={panel.hide} />}>
      <p>The page</p>
    </SideChat>
  );
}
function Counter({ onClose }: { onClose: () => void }) {
  const [n, setN] = useState(0);
  return (
    <>
      <button type="button" onClick={() => setN(v => v + 1)}>Count {n}</button>
      <button type="button" onClick={onClose}>Hide</button>
    </>
  );
}

describe('SideChat', () => {
  it('opens beside the page where there is room', () => {
    render(<Page />);
    expect(host.textContent).toContain('The page');
    const aside = host.querySelector('aside[aria-label="Helper"]') as HTMLElement;
    expect(aside.hidden).toBe(false);
    expect(button('Ask the helper')).toBeUndefined();
    expect(host.querySelector('.side-chat-split')!.classList.contains('is-closed')).toBe(false);
  });

  it('stays closed where it would cover the page, and mounts nothing until opened', () => {
    wide(false);
    render(<Page />);
    expect(host.querySelector('aside')).toBeNull();
    expect(host.querySelector('.side-chat-split')!.classList.contains('is-closed')).toBe(true);
    click('Ask the helper');
    expect(host.querySelector('aside')!.hidden).toBe(false);
  });

  it('is hidden and brought back without losing what it holds', () => {
    render(<Page />);
    click('Count 0');
    click('Hide');
    expect(host.querySelector('aside')!.hidden).toBe(true);
    click('Ask the helper');
    expect(host.querySelector('aside')!.hidden).toBe(false);
    expect(button('Count 1')).toBeDefined();
  });

  it('does not remember the choice unless asked to', () => {
    render(<Page />);
    click('Hide');
    act(() => root!.unmount());
    render(<Page />);
    expect(host.querySelector('aside')!.hidden).toBe(false);
  });

  it('remembers hiding and opening for the browser tab when asked to', () => {
    render(<Page rememberAs="here" />);
    click('Hide');
    act(() => root!.unmount());
    render(<Page rememberAs="here" />);
    expect(host.querySelector('aside')).toBeNull();                 // hidden last time, though there is room

    wide(false);
    click('Ask the helper');
    act(() => root!.unmount());
    render(<Page rememberAs="here" />);
    expect(host.querySelector('aside')!.hidden).toBe(false);        // opened last time, though the window is narrow
  });

  it('falls back to the default when the browser refuses storage', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const get = vi.spyOn(window.sessionStorage, 'getItem').mockImplementation(() => { throw new Error('denied'); });
    const set = vi.spyOn(window.sessionStorage, 'setItem').mockImplementation(() => { throw new Error('denied'); });
    try {
      render(<Page rememberAs="here" />);
      expect(host.querySelector('aside')!.hidden).toBe(false);
      click('Hide');
      expect(host.querySelector('aside')!.hidden).toBe(true);
      expect(error).toHaveBeenCalledTimes(2);
    } finally {
      get.mockRestore(); set.mockRestore(); error.mockRestore();
    }
  });
});

describe('ProjectsChat', () => {
  it('puts the assistant beside the page and sends what the owner writes', async () => {
    render(<ProjectsChat><p>Rocks</p></ProjectsChat>);
    expect(host.querySelector(`aside[aria-label="${PROJECTS_ASSISTANT}"] h2`)!.textContent).toBe(PROJECTS_ASSISTANT);
    await act(async () => {
      const box = host.querySelector('aside textarea[aria-label="Message"]') as HTMLTextAreaElement;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, 'What are my rocks this quarter?');
      box.dispatchEvent(new Event('input', { bubbles: true }));
      box.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(chat.send).toHaveBeenCalledWith('What are my rocks this quarter?');
  });

  it('opens no chat while the panel is closed', () => {
    wide(false);
    render(<ProjectsChat><p>Rocks</p></ProjectsChat>);
    expect(chat.sessions).toBe(0);
    click('Ask the projects assistant');
    expect(chat.sessions).toBeGreaterThan(0);
  });

  it('stays hidden on the next Projects tab once the owner hides it', () => {
    render(<ProjectsChat><p>Vision</p></ProjectsChat>);
    click('Hide');
    act(() => root!.unmount());
    render(<ProjectsChat><p>Rocks</p></ProjectsChat>);
    expect(host.querySelector('aside')).toBeNull();
    expect(button('Ask the projects assistant')).toBeDefined();
  });
});
