// apps/console/src/pages/chat/useChatSession.ts
import { useState, useRef, useEffect, useCallback } from 'react';
import { apiFetch } from '../../api.js';
import { currentChatId, keptInPlaceOf, makeMessage, parseSseEvent, pickRecoveredReply, withoutPageNote } from './chat-utils.js';
import { endStep, startStep, trace, type Work } from './activity.js';
import type { Message, HistoryMessage } from './types.js';

// localStorage key for persisting the conversationId across page reloads.
const CONV_ID_KEY = 'curia:chat:conversationId';
// Onboarding kickoff — set by the setup wizard page after form submission.
const ONBOARDING_KICKOFF_KEY = 'curia:onboarding:welcome-banner-pending';
const KICKOFF_TEXT = 'Just finished setup — say hi!';

const HISTORY_PAGE_SIZE = 25;

// Ack-and-stream (#985): the reply arrives over SSE, not the POST. If no terminal
// event arrives within this window (rare: a suppressed-duplicate turn or an agent
// crash), the client fetches /history once to recover a missed reply, then shows a
// soft notice and unlocks the composer WITHOUT closing the stream — a late reply
// still renders. Deliberately long so legitimately slow tasks are never cut off.
const REPLY_WATCHDOG_MS = 5 * 60_000;
// How long to wait for the SSE connection to open before POSTing anyway. If the
// stream is degraded the POST still publishes and the watchdog recovers the reply.
const SSE_OPEN_TIMEOUT_MS = 3_000;
// Shown when recovery ran, the /history fetch succeeded, but no reply has landed
// yet. Phrased conditionally ("if it arrives") because we genuinely can't tell a
// slow turn from a dropped one (e.g. an email-skill suppressed-duplicate turn that
// produces no chat reply at all) — so we don't promise a reply that may never come.
const STILL_WORKING_TEXT =
  'This is taking longer than usual. The reply will appear here if it arrives — you can also resend.';
// Shown when the server removed a password or key from what was just sent.
const SECRET_REMOVED_TEXT =
  'A password or key was removed from your message and not saved. To give Curia one, ask for a secure entry link.';
// Shown when recovery itself failed (the /history fetch errored or returned non-ok,
// e.g. an expired session or a server error). We have no basis to claim progress,
// so we tell the user the status is unknown rather than implying a reply is coming.
const RECOVERY_FAILED_TEXT =
  'Could not confirm your message status — the connection may have dropped. You can resend.';

interface ChatSession {
  messages: Message[];
  sending: boolean;
  /** The turn still being worked on, or null. Outlasts `sending` when a slow reply unlocks the message box. */
  work: Work | null;
  hasMore: boolean;
  loadingHistory: boolean;
  send: (text: string) => Promise<void>;
  loadMore: () => Promise<void>;
  /** This chat's id, or null before the first message or attachment, and while it is being looked up. */
  conversationId: string | null;
  /** False until the server has said which chat to open. Nothing can be attached before then. */
  ready: boolean;
  /** The id, creating it first if need be: a file can be attached before anything is said. */
  ensureConversationId: () => string;
}

interface HistoryResponse {
  messages: HistoryMessage[];
  hasMore: boolean;
}

function historyToMessages(items: HistoryMessage[]): Message[] {
  return items.map((item) => ({
    id: item.id,
    kind: (item.role === 'assistant' ? 'agent' : 'user') as Message['kind'],
    text: item.role === 'assistant' ? item.content : withoutPageNote(item.content),
    html: item.html ?? undefined,
    timestamp: new Date(item.timestamp),
  }));
}

/** The chat's id, creating and remembering it on first use. */
function ensureId(held: { current: string | null }, announce: (id: string) => void): string {
  if (held.current) return held.current;
  const newId = crypto.randomUUID();
  held.current = newId;
  announce(newId);
  rememberId(newId);
  return newId;
}

function rememberId(id: string): void {
  // Guarded for restricted browsing contexts (e.g. Safari private mode).
  try { localStorage.setItem(CONV_ID_KEY, id); } catch { /* best-effort */ }
}

export function useChatSession(): ChatSession {
  const [messages, setMessages] = useState<Message[]>([]);
  const [sending, setSending] = useState(false);
  const [work, setWork] = useState<Work | null>(null);
  // The same, for the stream handlers: they must see the latest steps without waiting for a render.
  const workRef = useRef<Work | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loadingHistory, setLoadingHistory] = useState(false);

  // isSending and isLoadingMore are refs so their guards are immune to stale closures.
  // Using refs rather than state prevents the IntersectionObserver from tearing
  // down and re-mounting on every loadMore cycle (which could cause a double-fetch
  // during the brief window when state hasn't propagated to the observer's closure).
  const isSending = useRef(false);
  const isLoadingMore = useRef(false);
  // Holds the active EventSource so cleanup can close it on unmount.
  const sourceRef = useRef<EventSource | null>(null);
  // Holds the in-flight reply watchdog timer so cleanup can clear it on unmount
  // (otherwise a turn that unmounts mid-flight leaves a up-to-5-minute timer that
  // later fires a post-unmount /history fetch + setState). See send() below.
  const watchdogRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // One conversationId per chat thread. The server says which (see currentChatId); localStorage is the fallback.
  // localStorage.getItem can throw SecurityError in restricted browsing contexts
  // (e.g. Safari private mode with strict settings), so we guard the read.
  const conversationId = useRef<string | null>(
    (() => {
      if (typeof window === 'undefined') return null;
      try { return localStorage.getItem(CONV_ID_KEY); } catch { return null; }
    })(),
  );
  // Null until the lookup finishes, so nothing is fetched for a chat that is about to be replaced.
  const [knownConversationId, setKnownConversationId] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  // Resolves when the id is settled; a message typed before then waits for it.
  const settledId = useRef<{ promise: Promise<void>; resolve: () => void } | null>(null);
  if (!settledId.current) {
    let resolve = () => {};
    const promise = new Promise<void>((done) => { resolve = done; });
    settledId.current = { promise, resolve };
  }
  const ensureConversationId = useCallback(() => ensureId(conversationId, setKnownConversationId), []);
  // One-shot kickoff: read and clear the onboarding flag synchronously so a
  // React strict-mode double-mount cannot fire a second auto-send.
  const pendingKickoff = useRef(
    (() => {
      if (typeof window === 'undefined') return false;
      let flag: string | null;
      try {
        // Guard getItem separately — throws SecurityError in restricted contexts (e.g. Safari private mode).
        flag = localStorage.getItem(ONBOARDING_KICKOFF_KEY);
      } catch { return false; }
      if (flag === null) return false;
      // Clear unconditionally so the flag is truly one-shot, even when we skip
      // the kickoff below because a conversation already exists.
      try {
        localStorage.removeItem(ONBOARDING_KICKOFF_KEY);
      } catch (err) {
        // removeItem failed after reading the flag. Log it but still fire the kickoff —
        // the worst case is a double-send on the next mount (harmless; conversationId
        // will exist by then and the guard below will prevent it).
        console.error('[useChatSession] failed to clear onboarding kickoff flag:', err);
      }
      if (conversationId.current) return false;
      return true;
    })(),
  );
  // ISO timestamp of the oldest loaded message — used as the pagination cursor.
  const oldestTimestamp = useRef<string | null>(null);

  // Close any in-flight SSE connection and clear the reply watchdog when the
  // component unmounts, so neither survives to fire after teardown.
  useEffect(() => () => {
    sourceRef.current?.close();
    if (watchdogRef.current) clearTimeout(watchdogRef.current);
  }, []);

  // On mount, find the chat to open and load its most recent history page.
  useEffect(() => {
    // Using an inner async function inside useEffect so we can await cleanly
    // while still returning a synchronous cleanup function from the effect.
    const load = async () => {
      const convId = await currentChatId(apiFetch, conversationId.current);
      if (convId) {
        conversationId.current = convId;
        rememberId(convId);
      }
      setKnownConversationId(convId);
      setReady(true);
      settledId.current!.resolve();
      if (!convId) return;
      setLoadingHistory(true);
      try {
        const res = await apiFetch(
          `/api/chat/history?conversationId=${encodeURIComponent(convId)}&limit=${HISTORY_PAGE_SIZE}`,
        );
        if (!res.ok) {
          console.error('[useChatSession] initial history fetch returned non-ok status:', res.status);
          return;
        }
        const data = (await res.json()) as HistoryResponse;
        if (data.messages.length === 0) return;
        const loaded = historyToMessages(data.messages);
        // Functional update guards against a race where the user sends a message
        // before history arrives: only replace state if no messages have been added yet.
        setMessages((prev) => (prev.length === 0 ? loaded : [...loaded, ...prev]));
        setHasMore(data.hasMore);
        // Record the timestamp of the oldest loaded message for subsequent loadMore calls.
        const first = data.messages[0];
        if (first) oldestTimestamp.current = first.timestamp;
      } catch (err: unknown) {
        // History fetch is best-effort — a failure doesn't prevent new messages.
        console.error('[useChatSession] initial history fetch failed:', err);
      } finally {
        setLoadingHistory(false);
      }
    };

    void load();
  // Run once on mount; conversationId.current is a ref, not a reactive dep.
  }, []);

  // Auto-send the onboarding kickoff message once on first mount. The one-shot guarantee comes
  // from the pendingKickoff ref below, not from the empty dep array. `send` reads only refs and
  // uses functional setState, so it holds no render-varying value and exhaustive-deps does not
  // flag its omission — no disable directive needed here.
  useEffect(() => {
    if (!pendingKickoff.current) return;
    void send(KICKOFF_TEXT);
  }, []);

  const loadMore = useCallback(async () => {
    const convId = conversationId.current;
    if (!convId || isLoadingMore.current || !hasMore) return;

    isLoadingMore.current = true;
    setLoadingHistory(true);
    try {
      const cursor = oldestTimestamp.current
        ? `&before=${encodeURIComponent(oldestTimestamp.current)}`
        : '';
      const res = await apiFetch(
        `/api/chat/history?conversationId=${encodeURIComponent(convId)}&limit=${HISTORY_PAGE_SIZE}${cursor}`,
      );
      if (!res.ok) {
        // Treat non-ok as terminal to prevent the IntersectionObserver from
        // re-triggering loadMore in an infinite retry loop while hasMore is still true.
        console.error('[useChatSession] loadMore returned non-ok status:', res.status);
        setHasMore(false);
        return;
      }
      const data = (await res.json()) as HistoryResponse;
      if (data.messages.length === 0) {
        setHasMore(false);
        return;
      }
      const older = historyToMessages(data.messages);
      setMessages((prev) => [...older, ...prev]);
      setHasMore(data.hasMore);
      const first = data.messages[0];
      if (first) oldestTimestamp.current = first.timestamp;
    } catch (err) {
      // Treat network errors as terminal (same infinite-retry guard as non-ok above).
      console.error('[useChatSession] loadMore failed:', err);
      setHasMore(false);
    } finally {
      isLoadingMore.current = false;
      setLoadingHistory(false);
    }
  }, [hasMore]);

  async function send(text: string): Promise<void> {
    if (isSending.current || text.trim().length === 0) return;
    // Claimed before waiting, so a second send cannot slip in meanwhile.
    isSending.current = true;
    setSending(true);
    await settledId.current!.promise;

    const convId = ensureId(conversationId, setKnownConversationId);

    // Close any stream left open by a prior turn's soft-recovery path, and clear
    // any pending watchdog, before starting a new one — never leak either.
    sourceRef.current?.close();
    sourceRef.current = null;
    if (watchdogRef.current) { clearTimeout(watchdogRef.current); watchdogRef.current = null; }

    // Optimistic append so the user sees their message immediately.
    const sent = makeMessage('user', withoutPageNote(text), { timestamp: new Date() });
    setMessages((prev) => [...prev, sent]);
    const showWork = (next: Work | null) => { workRef.current = next; setWork(next); };
    showWork({ startedAt: Date.now(), steps: [] });
    /** What was done stays in the thread, above whatever ends the turn. */
    const stepsDone = (): Message[] => trace(workRef.current?.steps ?? []).map(line => makeMessage('status', line));

    let source: EventSource | undefined;
    let settled = false;
    // Guards runRecovery so it runs at most once per turn — both the watchdog
    // timeout and a fatal stream close (onerror) can trigger it, and we never
    // want two recovery passes (which could post two notices).
    let recoveryStarted = false;

    // Unlock the composer (and stop the watchdog) without touching the stream —
    // used by the soft-recovery path so a late reply can still render. The
    // watchdog lives in a ref so the unmount cleanup can also clear it.
    const unlock = () => {
      if (watchdogRef.current) { clearTimeout(watchdogRef.current); watchdogRef.current = null; }
      isSending.current = false;
      setSending(false);
    };
    // Fully finish the turn: unlock and close the stream. Idempotent.
    const finalize = () => {
      if (settled) return;
      settled = true;
      unlock();
      showWork(null);
      source?.close();
      sourceRef.current = null;
    };

    // Recovery: fetch one history page and render a reply the SSE stream may have
    // missed. Triggered by the watchdog timeout OR a fatal stream close. Three
    // outcomes, each with honest feedback:
    //   1. reply found      → render it + finalize.
    //   2. fetch failed      → "couldn't confirm status, resend" (status unknown).
    //   3. fetch ok, no reply → soft "taking longer" notice, leave the stream open.
    // Runs at most once per turn (recoveryStarted guard).
    const runRecovery = async () => {
      if (recoveryStarted || settled) return;
      recoveryStarted = true;

      let fetchOk = false;
      try {
        const res = await apiFetch(
          `/api/chat/history?conversationId=${encodeURIComponent(convId)}&limit=${HISTORY_PAGE_SIZE}`,
        );
        // A terminal SSE event may have settled the turn during the await — bail
        // before mutating state so we don't append a duplicate or stale notice.
        if (settled) return;
        if (res.ok) {
          fetchOk = true;
          const data = (await res.json()) as HistoryResponse;
          if (settled) return;
          const recovered = pickRecoveredReply(data.messages);
          if (recovered) {
            const done = stepsDone();
            setMessages((prev) => [
              ...prev,
              ...done,
              makeMessage('agent', recovered.text, { html: recovered.html ?? undefined, timestamp: new Date() }),
            ]);
            finalize();
            return;
          }
        } else {
          console.error('[useChatSession] recovery history fetch non-ok:', res.status);
        }
      } catch (err) {
        console.error('[useChatSession] recovery history fetch failed:', err);
      }

      // Re-check after the try/catch: the turn may have settled while awaiting.
      if (settled) return;
      if (!fetchOk) {
        // Recovery itself failed — we can't claim progress. Tell the user the
        // status is unknown and finalize (close the dead stream; nothing more is
        // coming through it).
        setMessages((prev) => [...prev, makeMessage('error', RECOVERY_FAILED_TEXT)]);
        finalize();
        return;
      }

      // Fetch succeeded but no reply yet — soft notice, unlock, keep the stream
      // open so a late reply still renders. This open stream is closed by one of:
      // a late SSE reply (onmessage → finalize), the next send() (closes the prior
      // stream up top), or unmount cleanup. That closure contract is non-local.
      setMessages((prev) => [...prev, makeMessage('status', STILL_WORKING_TEXT)]);
      unlock();
    };

    try {
      // Open the SSE stream and wait for it to connect BEFORE the POST, so a fast
      // reply broadcast can't race past an unregistered stream. withCredentials
      // sends the session cookie, matching apiFetch behavior.
      source = new EventSource(
        `/api/chat/stream?conversationId=${encodeURIComponent(convId)}`,
        { withCredentials: true },
      );
      sourceRef.current = source;

      source.onmessage = (event: MessageEvent<string>) => {
        const parsed = parseSseEvent(event.data);
        if (!parsed) return;
        if (parsed.kind === 'step-start' || parsed.kind === 'step-end') {
          const current = workRef.current;
          if (!current) return;
          showWork({ ...current, steps: parsed.kind === 'step-start' ? startStep(current.steps, parsed) : endStep(current.steps, parsed) });
          return;
        }
        const done = stepsDone();
        if (parsed.kind === 'reply') {
          // Terminal: the agent's final reply for this turn.
          setMessages((prev) => [
            ...prev,
            ...done,
            makeMessage('agent', parsed.text, { html: parsed.html ?? undefined, timestamp: new Date() }),
          ]);
          finalize();
          return;
        }
        // parsed.kind === 'rejected' — terminal error.
        setMessages((prev) => [...prev, ...done, makeMessage('error', parsed.text)]);
        finalize();
      };

      source.onerror = (event) => {
        // EventSource auto-reconnects on transient errors (readyState CONNECTING) —
        // leave those alone so a reconnect can still deliver the terminal event.
        // But on a FATAL close (readyState CLOSED, e.g. an expired session 401 or a
        // dropped server) the browser will NOT reconnect: the terminal event can
        // never arrive over this stream. Don't make the user wait out the full
        // watchdog — recover immediately so a missed reply (or an honest "status
        // unknown" notice) surfaces in seconds rather than minutes.
        console.error('[useChatSession] SSE stream error (readyState=%d):', source?.readyState, event);
        if (source?.readyState === EventSource.CLOSED && !settled) {
          if (watchdogRef.current) { clearTimeout(watchdogRef.current); watchdogRef.current = null; }
          void runRecovery();
        }
      };

      // Wait for the stream to open, but don't block forever — if it doesn't open
      // within SSE_OPEN_TIMEOUT_MS, POST anyway and let the watchdog recover.
      await new Promise<void>((resolve) => {
        if (!source) { resolve(); return; }
        if (source.readyState === EventSource.OPEN) { resolve(); return; }
        const to = setTimeout(resolve, SSE_OPEN_TIMEOUT_MS);
        source.onopen = () => { clearTimeout(to); resolve(); };
      });

      const res = await apiFetch('/api/chat/messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: text, conversationId: convId }),
      });

      if (!res.ok) {
        let errMsg = `Error ${res.status}`;
        try {
          const errData = await res.json() as { error?: string };
          if (errData.error) errMsg = errData.error;
        } catch (bodyErr) {
          // Non-JSON error body — log for debugging, fall back to HTTP status.
          console.error('[useChatSession] failed to parse error response body:', bodyErr);
        }
        setMessages((prev) => [...prev, makeMessage('error', errMsg)]);
        finalize();
        return;
      }

      // If a secret was removed, the thread must show what was kept, not what was typed.
      try {
        const { keptMessage } = await res.json() as { keptMessage?: string };
        if (typeof keptMessage === 'string') {
          setMessages((prev) => keptInPlaceOf(prev, sent.id, keptMessage, makeMessage('status', SECRET_REMOVED_TEXT)));
        }
      } catch (ackErr) {
        console.error('[useChatSession] failed to read the send acknowledgement:', ackErr);
      }

      // 202 ack received. The reply arrives over SSE; arm the watchdog in case it
      // never does (suppressed-duplicate turn or agent crash). Guard on !settled:
      // a fast reply can fire between the onopen gate and the POST resolving, in
      // which case the turn is already finalized and arming the watchdog would
      // later append a duplicate of the already-rendered reply via /history.
      if (!settled) {
        watchdogRef.current = setTimeout(() => { void runRecovery(); }, REPLY_WATCHDOG_MS);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Network error';
      setMessages((prev) => [...prev, makeMessage('error', msg)]);
      finalize();
    }
    // NOTE: no finally that clears sending/closes the stream — the turn is
    // finished by the SSE terminal event, the watchdog, or an error path above.
  }

  return { messages, sending, work, hasMore, loadingHistory, send, loadMore, conversationId: knownConversationId, ready, ensureConversationId };
}
