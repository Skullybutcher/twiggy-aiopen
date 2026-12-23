'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent } from 'react';
import type { PreviewPayload } from '@/agent/genie';
import { useOrderEvents } from '@/components/orders/useOrderEvents';
import LiveCartPanel, { rupees } from './LiveCartPanel';
import type { ActiveConstraints, CartSnapshot } from './LiveCartPanel';
import PreviewApprovalCard from './PreviewApprovalCard';
import type { ChatAction, PendingConfirmation } from './PreviewApprovalCard';
import ToolTraceList from './ToolTraceList';
import type { ChatTrace } from './ToolTraceList';
import styles from './chat.module.css';

type Provider = 'gemini' | 'groq' | 'fallback';
type Busy = 'starting' | 'turn' | 'cart';
interface Session extends ActiveConstraints {
  sessionId: string;
  pendingConfirmation: PendingConfirmation | null;
}
interface Message {
  key: string;
  role: 'user' | 'assistant';
  content: string;
  trace: ChatTrace[];
  provider?: Provider;
  fallbackReason?: string;
  preview?: PreviewPayload;
  placedOrderId?: string;
}
interface SavedMessage extends Omit<Message, 'key' | 'trace'> {
  id: string;
  traceJson: Array<Partial<ChatTrace> & { outcome?: ChatTrace['status'] }> | null;
}
interface ChatHydration {
  session: Session;
  cart: CartSnapshot;
  messages: SavedMessage[];
}
type Turn = { sessionId: string; requestId: string; message: string } |
  { sessionId: string; requestId: string; action: ChatAction };
type EventPayloads = {
  session: Session;
  trace: ChatTrace;
  preview: PreviewPayload;
  cart: CartSnapshot;
  delta: { text: string };
  done: { provider: Provider; messageId: string; fallbackReason?: string; placedOrderId?: string };
  error: { message: string };
};
type ChatEvent = { [Key in keyof EventPayloads]: { type: Key; data: EventPayloads[Key] } }[keyof EventPayloads];

const sessionKey = 'twiggy.genie.session';
const providers: Record<Provider, string> = { gemini: 'Gemini', groq: 'Groq', fallback: 'Offline Fallback' };
const actionText: Record<ChatAction, string> = {
  confirm: 'Confirm order', confirm_high_value: 'Confirm high-value order', reject: 'Cancel preview',
};
const prompts = [
  'Order something spicy under ₹300 that arrives in 30 minutes, no peanuts',
  'Show me vegetarian dishes under ₹250',
  'Add a peanut dish to my cart',
  'Preview my order',
];
const emptyConstraints = { excludedAllergens: [], maxEtaMinutes: null };
const eventTypes = new Set(['session', 'trace', 'preview', 'cart', 'delta', 'done', 'error']);

function placementId(message: Message): string | undefined {
  if (message.role !== 'assistant') return;
  if (message.placedOrderId) return message.placedOrderId;
  // Older server replies carry the placement trace and a deterministic order link.
  if (!message.trace.some(({ tool, status }) => tool === 'place_order' && status === 'ok')) return;
  return /^Order ([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}): /i.exec(message.content)?.[1];
}

function rememberSession(id: string) {
  try { sessionStorage.setItem(sessionKey, id); } catch { /* The URL is sufficient if storage is unavailable. */ }
  const url = new URL(window.location.href);
  url.searchParams.set('sessionId', id);
  window.history.replaceState(null, '', url);
}

function rememberedSession() {
  const fromUrl = new URLSearchParams(window.location.search).get('sessionId');
  if (fromUrl) return fromUrl;
  try { return sessionStorage.getItem(sessionKey); } catch { return null; }
}

function hydrateMessages(messages: SavedMessage[]): Message[] {
  return messages.map(({ id, traceJson, ...message }) => ({
    ...message, key: id,
    trace: (traceJson ?? []).flatMap((entry, index) => {
      const status = entry.status ?? entry.outcome;
      return status && entry.tool ? [{
        id: entry.id ?? `${id}:${index}`, tool: entry.tool, status,
        durationMs: entry.durationMs, reasonCode: entry.reasonCode, summary: entry.summary,
      }] : [];
    }),
  }));
}

async function readEvents(response: Response, receive: (event: ChatEvent) => void) {
  if (!response.body || !response.headers.get('content-type')?.includes('text/event-stream')) {
    throw new Error('The chat did not return a stream.');
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let complete = false;
  try {
    while (true) {
      const chunk = await reader.read();
      buffer += decoder.decode(chunk.value, { stream: !chunk.done });
      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = frames.pop() ?? '';
      for (const frame of frames) {
        const lines = frame.split(/\r?\n/);
        const type = lines.find((line) => line.startsWith('event:'))?.slice(6).trim();
        const data = lines.filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trimStart()).join('\n');
        if (!type || !eventTypes.has(type) || !data) continue;
        receive({ type, data: JSON.parse(data) } as ChatEvent);
        if (type === 'done') complete = true;
      }
      if (chunk.done) break;
    }
  } finally {
    reader.releaseLock();
  }
  if (!complete) throw new Error('The connection ended before the reply finished.');
}

async function responseError(response: Response, fallback: string) {
  const body = await response.json().catch(() => null) as { error?: unknown } | null;
  return new Error(typeof body?.error === 'string' ? body.error : fallback);
}

export default function GenieChatClient() {
  const router = useRouter();
  const [session, setSession] = useState<Session | null>(null);
  const [cart, setCart] = useState<CartSnapshot | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState<Busy | null>('starting');
  const [error, setError] = useState('');
  const [retry, setRetry] = useState<Turn | null>(null);
  const [streamKey, setStreamKey] = useState<string | null>(null);
  const work = useRef<AbortController | null>(null);
  const log = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const cartDialog = useRef<HTMLDialogElement>(null);

  const adoptSession = useCallback((next: Session) => {
    rememberSession(next.sessionId);
    setSession(next);
  }, []);

  const load = useCallback(async (id: string | null, signal: AbortSignal) => {
    const fetchSession = (sessionId: string | null) => fetch(
      sessionId ? `/api/chat?sessionId=${encodeURIComponent(sessionId)}` : '/api/chat',
      { cache: 'no-store', signal },
    );
    let response = await fetchSession(id);
    if (id && (response.status === 400 || response.status === 404)) response = await fetchSession(null);
    if (response.status === 401) { router.replace('/login'); return; }
    if (!response.ok) throw await responseError(response, 'Couldn’t load the chat.');
    const saved = await response.json() as ChatHydration;
    if (signal.aborted) return;
    pinned.current = true;
    adoptSession(saved.session);
    setMessages(hydrateMessages(saved.messages));
    setCart(saved.cart);
    setRetry(null);
  }, [adoptSession, router]);

  const startWork = useCallback((kind: Busy, task: (signal: AbortSignal) => Promise<void>) => {
    if (work.current) return;
    const controller = new AbortController();
    work.current = controller;
    setError('');
    setBusy(kind);
    void task(controller.signal).catch((cause: unknown) => {
      if (!controller.signal.aborted) {
        setError(cause instanceof Error ? cause.message : 'Something went wrong. Please try again.');
      }
    }).finally(() => {
      if (work.current === controller) {
        work.current = null;
        setBusy(null);
      }
    });
  }, []);

  useEffect(() => {
    startWork('starting', (signal) => load(rememberedSession(), signal));
    return () => {
      work.current?.abort();
      work.current = null;
    };
  }, [load, startWork]);

  useEffect(() => {
    if (log.current && pinned.current) log.current.scrollTop = log.current.scrollHeight;
  }, [messages, session?.pendingConfirmation, busy]);

  async function send(turn: Turn, signal: AbortSignal) {
    const userKey = `user-${turn.requestId}`;
    const assistantKey = `assistant-${turn.requestId}`;
    const label = 'message' in turn ? turn.message : actionText[turn.action];
    let streamError: string | undefined;
    setRetry(null);
    setStreamKey(assistantKey);
    pinned.current = true;
    setMessages((previous) => [
      ...previous.filter(({ key }) => key !== userKey && key !== assistantKey),
      { key: userKey, role: 'user', content: label, trace: [] },
      { key: assistantKey, role: 'assistant', content: '', trace: [] },
    ]);
    const updateAssistant = (update: (entry: Message) => Message) => {
      setMessages((previous) => previous.map((entry) => entry.key === assistantKey ? update(entry) : entry));
    };
    try {
      const response = await fetch('/api/chat', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(turn), signal,
      });
      if (response.status === 401) { router.replace('/login'); return false; }
      if (!response.ok) throw await responseError(response, 'Couldn’t send this request.');
      await readEvents(response, (event) => {
        if (signal.aborted) return;
        switch (event.type) {
          case 'session': adoptSession(event.data); break;
          case 'cart': setCart(event.data); break;
          case 'trace': updateAssistant((entry) => ({
            ...entry, trace: entry.trace.some(({ id }) => id === event.data.id)
              ? entry.trace.map((item) => item.id === event.data.id ? event.data : item)
              : [...entry.trace, event.data],
          })); break;
          case 'preview': updateAssistant((entry) => ({ ...entry, preview: event.data })); break;
          case 'delta': updateAssistant((entry) => ({ ...entry, content: entry.content + event.data.text })); break;
          case 'done': updateAssistant((entry) => ({
            ...entry, provider: event.data.provider, fallbackReason: event.data.fallbackReason,
            placedOrderId: event.data.placedOrderId,
          })); break;
          case 'error': streamError = event.data.message; setError(streamError); break;
        }
      });
      return !streamError;
    } catch (cause) {
      if (signal.aborted) return false;
      setRetry(turn);
      throw cause;
    } finally {
      if (!signal.aborted) setStreamKey(null);
    }
  }

  function submitMessage(text: string) {
    const message = text.trim();
    if (!message || !session || work.current) return;
    setDraft('');
    const turn = { sessionId: session.sessionId, message, requestId: crypto.randomUUID() };
    startWork('turn', async (signal) => { await send(turn, signal); });
  }

  function submitAction(action: ChatAction) {
    if (!session?.pendingConfirmation || work.current) return;
    const turn = { sessionId: session.sessionId, action, requestId: crypto.randomUUID() };
    startWork('turn', async (signal) => { await send(turn, signal); });
  }

  function removeFromCart(dishId?: string) {
    if (!session || work.current) return;
    startWork('cart', async (signal) => {
      if (session.pendingConfirmation) {
        const cleared = await send({
          sessionId: session.sessionId, action: 'reject', requestId: crypto.randomUUID(),
        }, signal);
        if (!cleared) return;
      }
      const query = dishId ? `?dishId=${encodeURIComponent(dishId)}` : '';
      const response = await fetch(`/api/cart${query}`, { method: 'DELETE', signal });
      if (response.status === 401) { router.replace('/login'); return; }
      if (!response.ok) throw await responseError(response, 'Couldn’t update the cart.');
      const next = await response.json() as CartSnapshot;
      if (!signal.aborted) setCart(next);
    });
  }

  function onComposerKey(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      event.currentTarget.form?.requestSubmit();
    }
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    submitMessage(draft);
  }

  const locked = busy !== null || !session;
  const pending = session?.pendingConfirmation ?? null;
  const inlinePreview = pending && messages.some(({ preview }) => preview?.confirmation_id === pending.confirmationId);
  const previewActions = { busy: locked, onAction: submitAction, onPreview: () => submitMessage('Preview my order') };
  const cartProps = {
    cart, constraints: session ?? emptyConstraints, busy: locked,
    onRemove: removeFromCart, onClear: () => removeFromCart(),
  };

  const latestPlacement = messages.findLast((message) => placementId(message) !== undefined);
  const activeOrderId = latestPlacement ? placementId(latestPlacement) ?? null : null;
  const tracking = useOrderEvents(activeOrderId);

  return (
    <section className={styles.workspace} aria-labelledby="chat-title">
      <header className={styles.chatHeader}>
        <div><h1 id="chat-title">Chat with Genie</h1><p>Find something good and review your order before it’s placed.</p></div>
        <button type="button" className="button secondary" disabled={busy !== null} onClick={() => {
          setDraft('');
          startWork('starting', (signal) => load(null, signal));
        }}>New Chat</button>
      </header>
      <div className={styles.layout}>
        <section className={styles.conversation} aria-label="Conversation">
          <div className={styles.log} role="log" aria-label="Conversation messages" aria-live="polite"
            aria-busy={busy === 'turn'} ref={log} tabIndex={0}
            onScroll={(event) => {
              const element = event.currentTarget;
              pinned.current = element.scrollHeight - element.scrollTop - element.clientHeight < 70;
            }}>
            {!messages.length && !pending && <div className={styles.empty}>
              <span aria-hidden="true" className={styles.emptyMark}>g.</span>
              <h2>{busy === 'starting' ? 'Loading your chat…' : 'What sounds good?'}</h2>
              {busy !== 'starting' && <p>Ask for a dish, set a budget, or tell Genie what to avoid.</p>}
            </div>}
            {messages.map((message) => {
              const live = streamKey === message.key;
              if (message.role === 'assistant' && !message.content && !message.trace.length && !message.preview && !live) return null;
              return (
                <article key={message.key} className={styles.message} data-role={message.role}>
                  <header className={styles.messageHeader}>
                    <strong>{message.role === 'user' ? 'You' : 'Genie'}</strong>
                    {message.provider && <span className={styles.provider} title={message.fallbackReason}>
                      {providers[message.provider]}
                    </span>}
                  </header>
                  {message.preview ? <PreviewApprovalCard preview={message.preview} pending={pending} {...previewActions} />
                    : message.content ? <p className={styles.messageText}>{message.role === 'assistant' ? message.content.split(/(Order [0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/gi).map((part, index) => /^Order [0-9a-f-]{36}$/i.test(part) ? <Link key={index} href={`/orders/${part.slice(6)}`}>{part}</Link> : part) : message.content}</p>
                    : live ? <p className={styles.muted}>Working on it…</p> : null}
                  {message.key === latestPlacement?.key && activeOrderId && (
                    <p className={styles.muted} role="status">
                      {tracking.order ? <>
                        <strong>{tracking.order.status.replaceAll('_', ' ')}</strong>
                        {!tracking.terminal && ' · ' + tracking.order.etaRemainingMinutes + ' min remaining'}
                        {tracking.connection === 'reconnecting' && ' · Reconnecting'}
                      </> : tracking.connection === 'reconnecting' ? 'Reconnecting to order tracking' : 'Connecting to order tracking'}
                      {' · '}<Link href={'/orders/' + activeOrderId}>View order</Link>
                    </p>
                  )}
                  <ToolTraceList trace={message.trace} live={live} />
                </article>
              );
            })}
            {pending && !inlinePreview && <PreviewApprovalCard preview={null} pending={pending} {...previewActions} />}
          </div>
          <form onSubmit={onSubmit} className={styles.composer}>
            {error && <div className={`notice error ${styles.error}`} role="alert">
              {error}
              {retry && <button type="button" className={styles.quietButton} disabled={busy !== null}
                onClick={() => startWork('turn', async (signal) => { await send(retry, signal); })}>Retry request</button>}
              {!session && <button type="button" className={styles.quietButton} disabled={busy !== null}
                onClick={() => startWork('starting', (signal) => load(rememberedSession(), signal))}>Reload chat</button>}
            </div>}
            <label htmlFor="genie-message">Message Genie</label>
            <div className={styles.composerInput}>
              <textarea id="genie-message" rows={2} maxLength={2000} value={draft} disabled={locked}
                placeholder="e.g. Find something spicy under ₹300"
                onChange={(event) => setDraft(event.target.value)} onKeyDown={onComposerKey} />
              <button type="submit" className="button" disabled={locked || !draft.trim()}>Send <span aria-hidden="true">↑</span></button>
            </div>
            <p className={styles.composerHint} role="status">{busy === 'cart' ? 'Updating cart…' :
              busy === 'turn' ? 'Genie is working…' : 'Enter to send · Shift + Enter for a new line'}</p>
          </form>
        </section>
        <aside className={styles.sidebar} aria-label="Cart and suggestions">
          <div className={styles.desktopCart}><LiveCartPanel {...cartProps} /></div>
          <section className={styles.sidebarCard} aria-label="Things to try">
            <h2>Things to try</h2>
            <ul className={styles.promptList}>
              {prompts.map((prompt) => <li key={prompt}>
                <button type="button" onClick={() => submitMessage(prompt)} disabled={locked}>
                  <span>{prompt}</span><span aria-hidden="true">↗</span>
                </button>
              </li>)}
            </ul>
          </section>
        </aside>
      </div>
      <button type="button" className={`button ${styles.mobileCart}`} onClick={() => cartDialog.current?.showModal()}>
        View cart <span>{rupees(cart?.total ?? 0)}</span>
      </button>
      <dialog ref={cartDialog} className={styles.cartDialog} aria-label="Cart details">
        <form method="dialog" className={styles.dialogClose}><button type="submit" className="button secondary">Close cart</button></form>
        <LiveCartPanel {...cartProps} />
      </dialog>
    </section>
  );
}
