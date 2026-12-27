'use client';

import Link from 'next/link';
import { previewCartQuantity } from '@/components/cart-preview';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent } from 'react';
import type { PreviewPayload } from '@/agent/genie';
import { TwiggyMark } from '@/components/brand/TwiggyMark';
import LiveOrderTracker from './LiveOrderTracker';
import type { OrderTracker } from '@/lib/order-tracker';
import AssistantMessage from './AssistantMessage';
import DishCards from './DishCards';
import type { DishCard } from '@/lib/dish-card';
import LiveCartPanel, { rupees } from './LiveCartPanel';
import type { ActiveConstraints, CartSnapshot } from './LiveCartPanel';
import PreviewApprovalCard from './PreviewApprovalCard';
import type { ChatAction, PendingConfirmation } from './PreviewApprovalCard';
import ToolTraceList from './ToolTraceList';
import type { ChatTrace } from './ToolTraceList';
import styles from './chat.module.css';
import { useChatVoice } from './useChatVoice';
import { useGroupCartShare } from './useGroupCartShare';
import LiveVoiceModal from '../LiveVoiceModal';
import liveStyles from '../LiveVoiceModal.module.css';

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
  model?: string;
  uiCards?: DishCard[];
  fallbackReason?: string;
  preview?: PreviewPayload;
  placedOrderId?: string;
  orderTracker?: OrderTracker;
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
type Turn = { sessionId: string; requestId: string; voiceMode?: boolean; voiceConfirmationId?: string } &
  ({ message: string } | { action: ChatAction });
type EventPayloads = {
  status: { phase: 'thinking' };
  session: Session;
  tool_start: { id: string; name: string; summary: string };
  tool_result: { id: string; name: string; outcome: 'ok' | 'blocked' | 'error'; durationMs: number; summary: string; reasonCode?: string };
  cart: CartSnapshot;
  ui_cards: { type: 'dishes'; items: DishCard[] };
  text_delta: { delta: string };
  text_reset: Record<string, never>;
  done: { provider: Provider; model?: string; messageId: string; fallbackReason?: string; placedOrderId?: string;
    approvalGate?: PreviewPayload; cartSummary?: CartSnapshot; toolTrace: ChatTrace[]; orderTracker?: OrderTracker };
  error: { message: string };
};
type ChatEvent = { [Key in keyof EventPayloads]: { type: Key; data: EventPayloads[Key] } }[keyof EventPayloads];

const sessionKey = 'twiggy.genie.session';
const providers: Record<Provider, string> = { gemini: 'Gemini', groq: 'Groq', fallback: 'Offline Fallback' };
const actionText: Record<ChatAction, string> = {
  confirm: 'Confirm order', confirm_high_value: 'Confirm high-value order', reject: 'Cancel preview',
};
const prompts = [
  { label: 'Spicy, no peanuts', text: 'Order something spicy under ₹300 that arrives in 30 minutes, no peanuts' },
  { label: <>Veg under <span className="tabular-nums">₹250</span></>, text: 'Show me vegetarian dishes under ₹250' },
  { label: 'Try a peanut dish', text: 'Add a peanut dish to my cart' },
  { label: 'Preview my order', text: 'Preview my order' },
];
const emptyConstraints = { excludedAllergens: [], maxEtaMinutes: null };
const eventTypes = new Set(['status', 'session', 'tool_start', 'tool_result', 'cart', 'ui_cards', 'text_delta', 'text_reset', 'done', 'error']);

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
        if (type === 'done' || type === 'error') complete = true;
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
  const error = body?.error;
  if (typeof error === 'string') return new Error(error);
  if (error && typeof error === 'object' && 'message' in error && typeof error.message === 'string') return new Error(error.message);
  return new Error(fallback);
}

export default function GenieChatClient() {
  const router = useRouter();
  const [session, setSession] = useState<Session | null>(null);
  const [cart, setCart] = useState<CartSnapshot | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [usual, setUsual] = useState<Array<{ dishId: string; dishName: string; price: number }>>([]);
  const [mealPrompts, setMealPrompts] = useState<Array<{ label: string; text: string }>>([]);
  useEffect(() => {
    if (!session) return;
    const controller = new AbortController();
    fetch('/api/suggestions', { cache: 'no-store', signal: controller.signal })
      .then(async (response) => {
        if (response.ok) {
          const result = await response.json() as { suggestions: typeof usual; prompts: typeof mealPrompts };
          if (!controller.signal.aborted) {
            setUsual(result.suggestions);
            setMealPrompts(result.prompts ?? []);
          }
        }
      }).catch(() => {});
    return () => controller.abort();
  }, [session?.sessionId]);
  const [draft, setDraft] = useState('');
  const voice = useChatVoice(setDraft);
  const [liveMode, setLiveMode] = useState(false);
  const [busy, setBusy] = useState<Busy | null>('starting');
  const [error, setError] = useState('');
  const [dishError, setDishError] = useState<{ dishId: string; message: string } | null>(null);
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
    setDishError(null);
    setRetry(null);
  }, [adoptSession, router]);

  const startWork = useCallback((kind: Busy, task: (signal: AbortSignal) => Promise<void>) => {
    if (work.current) return;
    const controller = new AbortController();
    work.current = controller;
    setError('');
    setBusy(kind);
    return task(controller.signal).catch((cause: unknown) => {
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
    let replyText = '';
    let spokenReply = '';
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
        method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' }, body: JSON.stringify(turn), signal,
      });
      if (response.status === 401) { router.replace('/login'); return false; }
      if (!response.ok) throw await responseError(response, 'Couldn’t send this request.');
      await readEvents(response, (event) => {
        if (signal.aborted) return;
        switch (event.type) {
          case 'status': break;
          case 'session': adoptSession(event.data); break;
          case 'cart': setCart(event.data); break;
          case 'tool_start':
          case 'tool_result': {
            const { id, name, summary } = event.data;
            const trace: ChatTrace = event.type === 'tool_start' ? { id, tool: name, summary, status: 'running' }
              : { id, tool: name, status: event.data.outcome, durationMs: event.data.durationMs, reasonCode: event.data.reasonCode };
            updateAssistant((entry) => ({ ...entry, trace: entry.trace.some((item) => item.id === id)
              ? entry.trace.map((item) => item.id === id ? trace : item) : [...entry.trace, trace] }));
            break;
          }
          case 'ui_cards': updateAssistant((entry) => ({ ...entry, uiCards: event.data.items })); break;
          case 'text_reset': replyText = ''; updateAssistant((entry) => ({ ...entry, content: '' })); break;
          case 'text_delta':
            replyText += event.data.delta;
            updateAssistant((entry) => ({ ...entry, content: entry.content + event.data.delta }));
            break;
          case 'done':
            if (turn.voiceMode && event.data.approvalGate) {
              const preview = event.data.approvalGate;
              const items = preview.items.map(item => `${item.quantity} ${item.name}`).join(', ');
              spokenReply = `${items} from ${preview.restaurant.name}, total ₹${preview.total}. Review the preview and say confirm order or tap Confirm.`;
            } else if (turn.voiceMode && event.data.orderTracker) {
              const order = event.data.orderTracker;
              spokenReply = `Your order from ${order.restaurantName} is ${order.status.replaceAll('_', ' ').toLowerCase()}. Total ₹${order.total}.`;
            }
            if (event.data.cartSummary) setCart(event.data.cartSummary);
            updateAssistant((entry) => ({
              ...entry, provider: event.data.provider, model: event.data.model, fallbackReason: event.data.fallbackReason,
              placedOrderId: event.data.placedOrderId, orderTracker: event.data.orderTracker,
              preview: event.data.approvalGate, trace: event.data.toolTrace,
            }));
            break;
          case 'error': streamError = event.data.message; setError(streamError); break;
        }
      });
      if (streamError || signal.aborted) return false;
      if (!turn.voiceMode) voice.speak(replyText);
      return spokenReply || replyText;
    } catch (cause) {
      if (signal.aborted) return false;
      setRetry(turn);
      throw cause;
    } finally {
      if (!signal.aborted) setStreamKey(null);
    }
  }

  async function submitTurn(turn: Turn) {
    let answer = '';
    await startWork('turn', async signal => { answer = await send(turn, signal) || ''; });
    return answer;
  }

  function submitMessage(text: string, voiceMode = false) {
    const message = text.trim();
    if (!message || !session || work.current) return;
    if (!voiceMode) setDraft('');
    setDishError(null);
    return submitTurn({ sessionId: session.sessionId, message, requestId: crypto.randomUUID(), voiceMode });
  }

  function submitAction(action: ChatAction, voiceMode = false) {
    if (!session?.pendingConfirmation || work.current) return;
    setDishError(null);
    return submitTurn({ sessionId: session.sessionId, action, requestId: crypto.randomUUID(), voiceMode,
      voiceConfirmationId: voiceMode ? session.pendingConfirmation.confirmationId : undefined });
  }

  function updateCart(dishId?: string, quantity?: number, dish?: DishCard) {
    if (!session || !cart || work.current) return;
    const previous = cart;
    startWork('cart', async (signal) => {
      setDishError(null);
      const addition = dish && (!previous.restaurant || previous.restaurant.id === dish.restaurantId) ? {
        restaurant: { id: dish.restaurantId, name: dish.restaurantName, city: dish.city, open: dish.open },
        name: dish.name, unitPrice: dish.price,
      } : undefined;
      setCart(previewCartQuantity(previous, dishId, quantity ?? 0, addition));
      let reconciled = false;
      try {
        if (session.pendingConfirmation) {
          const cleared = await send({
            sessionId: session.sessionId, action: 'reject', requestId: crypto.randomUUID(),
          }, signal);
          if (!cleared) return;
        }
        const query = dishId && quantity === undefined ? `?dishId=${encodeURIComponent(dishId)}` : '';
        const response = await fetch(`/api/cart${query}`, quantity === undefined ? { method: 'DELETE', signal } : {
          method: 'PATCH', signal, headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ dishId, quantity,
            ...(session.excludedAllergens.length ? { extraAllergens: session.excludedAllergens } : {}),
            ...(session.maxEtaMinutes !== null ? { maxEtaMinutes: session.maxEtaMinutes } : {}),
          }),
        });
        if (response.status === 401) { router.replace('/login'); return; }
        if (!response.ok) throw await responseError(response, 'Couldn’t update the cart.');
        const next = await response.json() as CartSnapshot;
        if (!signal.aborted) {
          setCart(next);
          reconciled = true;
        }
      } catch (cause) {
        if (!dish || signal.aborted) throw cause;
        setDishError({ dishId: dish.dishId, message: cause instanceof Error ? cause.message : 'Couldn’t update the cart.' });
      } finally {
        if (!reconciled && !signal.aborted) setCart(previous);
      }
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

  const micLabel = voice.listening ? 'Stop voice input' : 'Start voice input';
  const locked = busy !== null || !session || voice.listening;
  const pending = session?.pendingConfirmation ?? null;
  const activePreview = pending && messages.findLast(({ preview }) => preview?.confirmation_id === pending.confirmationId)?.preview;
  const inlinePreview = !!activePreview;
  const latestReply = messages.findLast(({ role, provider }) => role === 'assistant' && provider);
  async function liveTurn(text: string, action?: ChatAction) {
    if (activePreview && pending) {
      if (action === 'reject') return await submitAction('reject', true) ?? '';
      // Live Mode also sends a confirmation action for short acknowledgements.
      // Check the original transcript before forwarding any approval to the server.
      if (action) {
        const phrase = text.toLowerCase().replace(/^[\s.,!?]+|[\s.,!?]+$/g, '').replace(/[,\s]+/g, ' ');
        const explicit = /^(?:confirm order|yes confirm(?: order)?|confirm and place order|(?:yes |please )?place (?:the )?order|(?:(?:okay )?go ahead and |looks good )?place it|order it|book it|(?:haan )?(?:order|place|confirm) kar do)$/;
        if (!explicit.test(phrase)) {
          return 'Please say “confirm order” or tap Confirm to approve this preview.';
        }
        return await submitAction(pending.highValuePrompted ? 'confirm_high_value' : 'confirm', true) ?? '';
      }
    }
    return await submitMessage(text, true) ?? '';
  }
  const previewActions = { busy: locked, onAction: submitAction, onPreview: () => submitMessage('Preview my order') };
  const group = useGroupCartShare(session?.sessionId, Boolean(cart?.restaurant), locked, setCart);
  const groupControls = cart?.restaurant && <div className={styles.groupShare}>
    {group.invite ? <>
      <span className={styles.groupGuest}>30-min invite · expires {new Date(group.invite.expiresAt).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })} IST</span>
      <input type="url" readOnly aria-label="Group invite URL" value={group.invite.href}
        onFocus={event => event.currentTarget.select()} />
      <button type="button" className={styles.quietButton} onClick={() => { if (group.invite) void group.copy(group.invite); }}>Copy link</button>
      <button type="button" className={styles.quietButton} disabled={group.working} onClick={() => void group.update(true)}>Close link</button>
    </> : <button type="button" className={styles.quietButton} disabled={locked || group.working}
      onClick={() => void group.update()}>Share group link</button>}
    {group.feedback && <span role="status" className={styles.muted}>{group.feedback}</span>}
  </div>;
  const cartProps = {
    cart, constraints: session ?? emptyConstraints, busy: locked, groupControls,
    onRemove: (dishId: string) => updateCart(dishId), onClear: () => updateCart(),
    onQuantity: (dishId: string, quantity: number) => updateCart(dishId, quantity),
  };
  const latestProvider = messages.findLast(({ provider }) => provider !== undefined);

  return (
    <section className={styles.workspace} aria-labelledby="chat-title">
      <h1 className={styles.srOnly} id="chat-title">Chat with Genie</h1>
      <div className={styles.layout}>
        <section className={styles.conversation} aria-label="Conversation">
          <header className={styles.chatHeader}>
            <span className={styles.connection} data-provider={latestProvider?.provider}
              role="status" title={[latestProvider?.model, latestProvider?.fallbackReason].filter(Boolean).join(' · ') || undefined}>
              {latestProvider?.provider ? providers[latestProvider.provider] : busy === 'starting' ? 'Connecting…' : 'Genie'}
            </span>
            <div className={styles.chatActions}>
              <button type="button" className={`${styles.quietButton} ${styles.mobileCart}`} onClick={() => cartDialog.current?.showModal()}>
                View cart <span className="tabular-nums">{rupees(cart?.total ?? 0)}</span>
              </button>
              <button type="button" className={styles.quietButton} disabled={busy === 'starting' || busy === 'cart' || voice.listening} onClick={() => {
                work.current?.abort();
                work.current = null;
                setStreamKey(null);
                setDraft('');
                startWork('starting', (signal) => load(null, signal));
              }}>New chat</button>
            </div>
          </header>
          <div className={styles.log} role="log" aria-label="Conversation messages" aria-live="polite"
            aria-busy={busy === 'turn'} ref={log} tabIndex={0}
            onScroll={(event) => {
              const element = event.currentTarget;
              pinned.current = element.scrollHeight - element.scrollTop - element.clientHeight < 70;
            }}>
            {!messages.length && !pending && <div className={styles.empty}>
              <TwiggyMark decorative size={28} className={styles.emptyMark} />
              <h2>{busy === 'starting' ? 'Loading your chat…' : 'What sounds good?'}</h2>
              {busy !== 'starting' && <p>Ask for a dish, set a budget, or tell Genie what to avoid.</p>}
            </div>}
            {messages.map((message) => {
              const live = streamKey === message.key;
              const city = cart?.restaurant && cart.restaurant.id === message.preview?.restaurant.id ? cart.restaurant.city : undefined;
              if (message.role === 'assistant' && !message.content && !message.trace.length && !message.preview && !live) return null;
              return (
                <article key={message.key} className={styles.message} data-role={message.role}>
                  <header className={styles.messageHeader}>
                    <strong>{message.role === 'user' ? 'You' : 'Genie'}</strong>
                    {message.provider && <span className={styles.provider} title={[message.model, message.fallbackReason].filter(Boolean).join(' · ') || undefined}>
                      {providers[message.provider]}
                    </span>}
                  </header>
                  <ToolTraceList trace={message.trace} live={live} />
                  {message.preview ? <PreviewApprovalCard preview={message.preview} pending={pending} city={city} cartItems={cart?.items} {...previewActions} />
                    : message.orderTracker ? null
                    : message.content ? (message.role === 'assistant'
                      ? <AssistantMessage content={message.content} orderId={placementId(message)} />
                      : <p className={styles.messageText}>{message.content}</p>)
                    : live ? <p className={styles.muted}>Working on it…</p> : null}
                  {message.uiCards?.length ? <DishCards cards={message.uiCards} cart={cart} disabled={locked}
                    error={dishError} onQuantity={(dish, quantity) => updateCart(dish.dishId, quantity, dish)} /> : null}
                  {message.orderTracker ? <LiveOrderTracker key={message.orderTracker.orderId} initial={message.orderTracker} />
                    : placementId(message) && <Link href={`/orders/${placementId(message)}`}>View order</Link>}
                </article>
              );
            })}
            {pending && !inlinePreview && !streamKey && <PreviewApprovalCard preview={null} pending={pending} {...previewActions} />}
          </div>
          <form onSubmit={onSubmit} className={styles.composer}>
            {usual.length > 0 && <section aria-label="Your usual">
              <h2>Your usual</h2>
              <ul className={styles.promptList}>
                {usual.map((dish) => <li key={dish.dishId}><button type="button" disabled={locked}
                  onClick={() => submitMessage(`add ${dish.dishId}`)}>{dish.dishName} · {rupees(dish.price)}</button></li>)}
              </ul>
            </section>}
            {error && <div className={styles.error} role="alert">
              {error}
              {retry && <button type="button" className={styles.quietButton} disabled={busy !== null}
                onClick={() => startWork('turn', async (signal) => { await send(retry, signal); })}>Retry request</button>}
              {!session && <button type="button" className={styles.quietButton} disabled={busy !== null}
                onClick={() => startWork('starting', (signal) => load(rememberedSession(), signal))}>Reload chat</button>}
            </div>}
            <ul className={styles.promptList} aria-label="Things to try">
              {[...mealPrompts, ...prompts].map(({ label, text }) => <li key={text}>
                <button type="button" onClick={() => submitMessage(text)} disabled={locked} title={text}>{label}</button>
              </li>)}
            </ul>
            <label className={styles.srOnly} htmlFor="genie-message">Message Genie</label>
            <div className={styles.composerInput}>
              {voice.supported && <button type="button" className={styles.mic} aria-pressed={voice.listening}
                aria-label={micLabel} title={micLabel} disabled={locked && !voice.listening} onClick={voice.toggleMic}>
                <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none"
                  stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                  {voice.listening ? <rect x="5" y="5" width="14" height="14" rx="2" fill="currentColor" stroke="none" /> : <>
                    <rect x="9" y="2" width="6" height="13" rx="3" />
                    <path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3M9 22h6" />
                  </>}
                </svg>
              </button>}
              <textarea id="genie-message" rows={2} maxLength={2000} value={draft} disabled={locked}
                placeholder="Ask Genie for a dish or set a budget"
                onChange={(event) => setDraft(event.target.value)} onKeyDown={onComposerKey} />
              <button type="submit" className={styles.primaryButton} disabled={locked || !draft.trim()}>Send</button>
            </div>
            <div className={styles.voiceRow}>
              <button type="button" className={liveStyles.trigger} disabled={locked} aria-haspopup="dialog"
                onClick={() => setLiveMode(true)}>
                <svg aria-hidden="true" width="16" height="16" viewBox="0 0 20 20" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                  <path d="M2 8v4M6 5v10M10 2v16M14 6v8M18 8v4" />
                </svg>
                Live
              </button>
              <p className={styles.composerHint} role="status">{voice.listening ? 'Listening…' : busy === 'cart' ? 'Updating cart…' :
                busy === 'turn' ? 'Genie is working…' : voice.error || 'Enter to send · Shift + Enter for a new line'}</p>
              {voice.canSpeak && <button type="button" aria-pressed={voice.voiceReply} onClick={voice.toggleReply}>
                Voice Reply {voice.voiceReply ? 'On' : 'Off'}
              </button>}
            </div>
          </form>
        </section>
        <aside className={styles.sidebar} aria-label="Cart">
          <LiveCartPanel {...cartProps} />
        </aside>
      </div>
      <dialog ref={cartDialog} className={styles.cartDialog} aria-label="Cart details">
        <form method="dialog" className={styles.dialogClose}><button type="submit" className={styles.secondaryButton}>Close cart</button></form>
        <LiveCartPanel {...cartProps} />
      </dialog>
      {liveMode && <LiveVoiceModal onClose={() => setLiveMode(false)} onTurn={liveTurn} busy={locked}
        cards={(onAction, disabled) => <>
          {activePreview && <PreviewApprovalCard preview={activePreview} pending={pending} busy={disabled}
            onAction={onAction} onPreview={() => submitMessage('Preview my order')} />}
          {latestReply?.uiCards?.length && <DishCards cards={latestReply.uiCards} cart={cart} disabled={disabled}
            error={dishError} onQuantity={(dish, quantity) => updateCart(dish.dishId, quantity, dish)} />}
          {latestReply?.orderTracker && <LiveOrderTracker key={latestReply.orderTracker.orderId} initial={latestReply.orderTracker} />}
        </>} />}
    </section>
  );
}
