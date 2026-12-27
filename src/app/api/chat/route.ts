import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { and, desc, eq, gte, count, sql } from 'drizzle-orm';
import { orderTracker, trackerSnapshot } from '@/lib/order-tracker';
import { getOrder } from '@/services/orders';
import { z } from 'zod';
import { extractGenieConstraints, previewPayload, runGenieTurn, traceTool, wantsLatestOrder, wantsSuggestions } from '@/agent/genie';
import type { TraceEvent } from '@/agent/genie';
import { createGenieMcpBridge, executeApprovedPlaceOrder, genieToolNames } from '@/agent/mcp-bridge';
import { getDb } from '@/db';
import { chatMessages, chatSessions, orders } from '@/db/schema';
import { classifyApprovalIntent } from '@/domain/approval';
import { tightenEtaLimit } from '@/domain/guardrails';
import { dishCard } from '@/lib/dish-card';
import type { DishCandidate, DishCard } from '@/lib/dish-card';
import { assertSameOrigin, authErrorResponse, getSessionUser } from '@/services/auth';
import { rateLimit } from '@/lib/rate-limit';
import {
  clearPendingConfirmation, evaluateApprovalGate, getOrCreateChatSession, mergeSessionConstraints,
  NotFoundError, setPendingConfirmation,
} from '@/services/chat-session';
import type { ChatSession } from '@/services/chat-session';
import { getProfile } from '@/services/profile';
import { resolveNamedOrder } from '@/services/named-order';
import { getSuggestions } from '@/services/suggestions';
import { verifyDishCards } from '@/services/search';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const noStore = { 'Cache-Control': 'no-store' };
const turnInput = z.strictObject({
  sessionId: z.uuid().optional(),
  requestId: z.string().trim().min(1).max(120).optional(),
  message: z.string().trim().min(1).max(2000).optional(),
  action: z.enum(['confirm', 'confirm_high_value', 'reject']).optional(),
  stream: z.boolean().optional(),
  voiceMode: z.boolean().default(false),
  voiceConfirmationId: z.uuid().optional(),
}).refine(({ message, action }) => Boolean(message || action));
type TurnInput = z.infer<typeof turnInput>;

const object = z.record(z.string(), z.unknown());
const storedTurn = z.object({
  provider: z.enum(['gemini', 'groq', 'fallback']),
  model: z.string().max(96).optional(),
  uiCards: z.array(dishCard).max(5).optional(),
  fallbackReason: z.string().max(160).optional(),
  trace: z.array(z.object({
    id: z.uuid(), tool: z.string(), status: z.enum(['ok', 'blocked', 'error']),
    durationMs: z.number().optional(), reasonCode: z.string().optional(),
  })).max(6),
  preview: previewPayload.optional(),
  placedOrderId: z.uuid().optional(),
  orderTracker: orderTracker.optional(),
  usage: z.array(z.object({
    provider: z.enum(['gemini', 'groq']),
    model: z.string().optional(),
    inputTokens: z.number().int().nonnegative().nullable(),
    outputTokens: z.number().int().nonnegative().nullable(),
  })).optional(),
  cart: object.optional(),
  error: z.string().optional(),
});
type StoredTurn = z.infer<typeof storedTurn>;
type EventName = 'status' | 'session' | 'tool_start' | 'tool_result' | 'ui_cards' | 'cart' | 'text_delta' | 'text_reset' | 'done' | 'error';
type Emit = (event: EventName, body: unknown) => void;
const knownTools = new Set<string>([...genieToolNames, 'place_order']);
const toolProgress: Record<TraceEvent['tool'], string> = {
  search_restaurants: 'Searching restaurants', get_menu: 'Checking the menu',
  get_personalized_recommendations: 'Checking personalized picks', add_to_cart: 'Updating the cart',
  view_cart: 'Checking the cart', preview_order: 'Checking the order preview',
  place_order: 'Placing the approved order', track_order: 'Checking the order status', cancel_order: 'Cancelling the order',
};

function modelHistory(messages: Awaited<ReturnType<typeof getOrCreateChatSession>>['messages']) {
  return messages.slice(-8).map(({ role, content, traceJson }) => {
    if (role === 'user') return { role, content };
    const turn = storedTurn.safeParse(traceJson);
    // Exclude prior assistant prose and catalogue payloads from the next prompt.
    const actions = turn.success ? turn.data.trace
      .filter(({ tool }) => knownTools.has(tool))
      .map(({ tool, status }) => `${tool} (${status})`).join(', ') : '';
    return { role, content: actions ? `Prior tool outcomes: ${actions}.` : 'Prior assistant reply omitted.' };
  });
}

function jsonError(message: string, status: number) {
  return Response.json({ error: message }, { status, headers: noStore });
}

function failure(error: unknown) {
  if (error instanceof NotFoundError) return jsonError('Chat session not found', 404);
  const response = authErrorResponse(error);
  if (response.status === 500) return jsonError('Chat unavailable', 500);
  response.headers.set('Cache-Control', 'no-store');
  return response;
}

function sessionPayload(session: ChatSession) {
  return {
    sessionId: session.id, excludedAllergens: session.excludedAllergens, maxEtaMinutes: session.maxEtaMinutes,
    pendingConfirmation: session.pendingConfirmationId ? {
      confirmationId: session.pendingConfirmationId, total: session.pendingTotal,
      requiresHighValueAck: session.pendingRequiresHighValueAck, highValuePrompted: session.highValuePrompted,
    } : null,
  };
}

function stream(requestSignal: AbortSignal, run: (emit: Emit, signal: AbortSignal) => Promise<void>) {
  const encoder = new TextEncoder();
  const client = new AbortController();
  const signal = AbortSignal.any([requestSignal, client.signal]);
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      if (signal.aborted) {
        controller.close();
        void run(() => {}, signal).catch(() => {});
        return;
      }
      let closed = false;
      const close = () => {
        if (closed) return;
        closed = true;
        signal.removeEventListener('abort', close);
        if (!client.signal.aborted) controller.close();
      };
      signal.addEventListener('abort', close, { once: true });
      const emit: Emit = (event, data) => {
        if (!closed && !signal.aborted) controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      };
      emit('status', { phase: 'thinking' });
      void run(emit, signal).catch(() => emit('error', { message: 'Chat could not finish this turn.' })).finally(close);
    },
    cancel() { client.abort(); },
  });
  return new Response(body, { headers: {
    'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform',
    'X-Accel-Buffering': 'no', Connection: 'keep-alive', Vary: 'Accept',
  } });
}

// These IDs address durable user claims and assistant replies without an extra schema column.
function turnId(userId: string, requestId: string, purpose: 'request' | 'reply' | 'session') {
  const hex = createHash('sha256').update(JSON.stringify(['twiggy chat v1', userId, requestId, purpose])).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

const actionLabels = {
  confirm: 'Confirm',
  confirm_high_value: 'Confirm high-value order',
  reject: 'Cancel preview',
};

async function claimTurn(userId: string, input: TurnInput) {
  const key = input.requestId ?? randomUUID();
  const requestId = turnId(userId, key, 'request');
  const replyId = turnId(userId, key, 'reply');
  const db = getDb();
  const [existing] = await db.select({ sessionId: chatMessages.sessionId }).from(chatMessages)
    .innerJoin(chatSessions, eq(chatMessages.sessionId, chatSessions.id))
    .where(and(eq(chatMessages.id, requestId), eq(chatSessions.userId, userId), eq(chatMessages.role, 'user')));

  if (existing && input.sessionId && existing.sessionId !== input.sessionId) {
    return { conflict: true } as const;
  }
  let sessionId = input.sessionId ?? existing?.sessionId;
  if (sessionId === undefined) {
    sessionId = turnId(userId, key, 'session');
    await db.insert(chatSessions).values({ id: sessionId, userId }).onConflictDoNothing();
  }
  if (existing) {
    return { session: await getOrCreateChatSession(userId, sessionId), replyId, claimed: false } as const;
  }
  const content = input.message ?? (input.action ? actionLabels[input.action] : '');
  // Serialize claims by locking the parent first. The second statement sees any
  // committed claim from a competing transaction before it can add another turn.
  // An interrupted turn stops blocking new IDs after the route's time limit,
  // while its own immutable request ID can never run again.
  const [, claim] = await db.batch([
    db.select({ id: chatSessions.id }).from(chatSessions)
      .where(and(eq(chatSessions.id, sessionId), eq(chatSessions.userId, userId))).for('update'),
    db.execute(sql`
      INSERT INTO ${chatMessages} (id, session_id, role, content, trace_json)
      SELECT ${requestId}::uuid, s.id, 'user', ${content}, jsonb_build_object('replyId', ${replyId}::text)
      FROM ${chatSessions} s
      WHERE s.id = ${sessionId}::uuid AND s.user_id = ${userId}::uuid
        AND NOT EXISTS (
          SELECT 1 FROM ${chatMessages} pending
          WHERE pending.session_id = s.id AND pending.role = 'user'
            AND pending.created_at > now() - interval '90 seconds'
            AND pending.trace_json ? 'replyId'
            AND NOT EXISTS (
              SELECT 1 FROM ${chatMessages} reply
              WHERE reply.id = (pending.trace_json->>'replyId')::uuid AND reply.session_id = s.id
            )
        )
      ON CONFLICT (id) DO NOTHING RETURNING id
    `),
  ]);
  const reloaded = await getOrCreateChatSession(userId, sessionId);
  const session = { ...reloaded, messages: reloaded.messages.filter((message) => message.id !== requestId) };
  return { session, replyId, claimed: claim.rows.length > 0 } as const;
}

function replyPayload(messageId: string, { provider, model, fallbackReason, placedOrderId, orderTracker, usage, uiCards, preview, cart, trace }: StoredTurn) {
  return { provider, model, messageId, fallbackReason, placedOrderId, orderTracker, usage, uiCards, approvalGate: preview, cartSummary: cart, toolTrace: trace };
}

function emitTool(emit: Emit, entry: TraceEvent | StoredTurn['trace'][number]) {
  if (!knownTools.has(entry.tool)) return;
  const { id, tool: name, status, durationMs, reasonCode } = entry;
  const label = toolProgress[name as TraceEvent['tool']];
  if (status === 'running') emit('tool_start', { id, name, summary: `${label}…` });
  else emit('tool_result', { id, name, ok: status === 'ok', outcome: status, durationMs: durationMs ?? 0, summary: label, reasonCode });
}

async function emitReply(emit: Emit, signal: AbortSignal, text: string, messageId: string, saved: StoredTurn, streamed = '') {
  if (streamed && (!text.startsWith(streamed) || saved.uiCards?.length)) {
    emit('text_reset', {});
    streamed = '';
  }
  if (saved.uiCards?.length) emit('ui_cards', { type: 'dishes', items: saved.uiCards });
  const chunks = text.slice(streamed.length).match(/(?:\S+\s*|\s+)/g) ?? [];
  for (let index = 0; index < chunks.length; index += 4) {
    signal.throwIfAborted();
    emit('text_delta', { delta: chunks.slice(index, index + 4).join('') });
    if (index + 4 < chunks.length) await delay(12, undefined, { signal });
  }
  emit('done', replyPayload(messageId, saved));
}

async function replayTurn(session: ChatSession, replyId: string, request: Request, streaming: boolean) {
  const [message] = await getDb().select().from(chatMessages)
    .where(and(eq(chatMessages.id, replyId), eq(chatMessages.sessionId, session.id), eq(chatMessages.role, 'assistant')));
  if (!message) {
    // A concurrent or interrupted request already claimed this ID. Never evaluate it again.
    return Response.json({ error: 'This chat has a request in progress, or this request was interrupted.' }, {
      status: 409, headers: { ...noStore, 'Retry-After': '1' },
    });
  }
  const replay = storedTurn.parse(message.traceJson);
  if (replay.uiCards?.length) {
    replay.uiCards = await verifyDishCards(session.userId, replay.uiCards, session).catch(() => []);
  }
  if (replay.preview?.confirmation_id !== session.pendingConfirmationId) delete replay.preview;
  if (session.updatedAt > message.createdAt) delete replay.cart;
  const state = sessionPayload(session);
  if (!streaming) return jsonReply(state, message.content, message.id, replay);
  return stream(request.signal, async (emit, signal) => {
    emit('session', state);
    for (const trace of replay.trace) emitTool(emit, trace);
    if (replay.cart) emit('cart', replay.cart);
    if (replay.error) emit('error', { message: replay.error });
    await emitReply(emit, signal, message.content, message.id, replay);
  });
}

function jsonReply(session: ReturnType<typeof sessionPayload>, text: string, messageId: string, saved: StoredTurn) {
  return Response.json({ session, text, ...replyPayload(messageId, saved), error: saved.error }, { headers: { ...noStore, Vary: 'Accept' } });
}

async function hostedAllowance(userId: string) {
  if (!process.env.GEMINI_API_KEY?.trim() && !process.env.GROQ_API_KEY?.trim()) return false;
  const [row] = await getDb().select({ turns: count() }).from(chatMessages)
    .innerJoin(chatSessions, eq(chatMessages.sessionId, chatSessions.id))
    .where(and(eq(chatSessions.userId, userId), eq(chatMessages.role, 'user'),
      gte(chatMessages.createdAt, sql`now() - interval '1 minute'`)));
  return row.turns <= 6;
}

const placedOrder = z.object({
  order_id: z.uuid(), status: z.string(), promised_eta: z.number().int(),
  total: z.number().int(), already_placed: z.boolean(),
});

async function runClaimedTurn(
  original: Awaited<ReturnType<typeof getOrCreateChatSession>>, replyId: string, input: TurnInput, signal: AbortSignal, emit?: Emit,
) {
  let session: ChatSession = original;
  const userId = session.userId;
  const message = input.message ?? '';
  const saved: StoredTurn = { provider: 'fallback', model: 'offline', trace: [] };
  let text = '';
  let streamed = '';
  let trackedOrderId: string | undefined;
  let state = sessionPayload(session);
  const emitSession = () => { state = sessionPayload(session); emit?.('session', state); };
  const auditTrace = (entry: TraceEvent) => {
    if (emit) emitTool(emit, entry);
    if (entry.status !== 'running') saved.trace.push({ ...entry, status: entry.status });
  };

  try {
    signal.throwIfAborted();
    const extracted = extractGenieConstraints(message);
    if (extracted.excludedAllergens.length || extracted.maxEtaMinutes !== null) {
      session = await mergeSessionConstraints(userId, session.id, extracted);
    }
    emitSession();
    const approval = {
      userText: input.action === 'reject' ? 'cancel' : message,
      explicitConfirmButton: input.action === 'confirm',
      highValueConfirmButton: input.action === 'confirm_high_value',
    };
    const attemptedApproval = approval.explicitConfirmButton || approval.highValueConfirmButton ||
      classifyApprovalIntent(approval.userText) === 'approve';
    if (input.voiceMode && (input.action || attemptedApproval) &&
        (!input.action || !input.voiceConfirmationId || input.voiceConfirmationId !== session.pendingConfirmationId)) {
      text = 'Please review the current preview and say confirm order or tap Confirm.';
    } else if (session.highValuePrompted && attemptedApproval && input.requestId === undefined) {
      text = 'Confirm again with a new request ID to approve this high-value order.';
    } else {
      signal.throwIfAborted();
      const decision = await evaluateApprovalGate(session, approval);
      switch (decision.action) {
        case 'reject':
          session = await clearPendingConfirmation(userId, session.id);
          emitSession();
          text = 'I cleared the pending order preview.';
          break;
        case 'ask_high_value_confirm':
          session = { ...session, highValuePrompted: true };
          emitSession();
          text = `This order totals ₹${decision.total}, above ₹2,000. Please confirm again to place it.`;
          break;
        case 'place_order': {
          const result = await traceTool('place_order', () =>
            executeApprovedPlaceOrder(userId, decision.confirmationId, decision.highValueAck), auditTrace);
          if (!result.ok) {
            text = result.message;
            break;
          }
          const placed = placedOrder.parse(result.output);
          saved.placedOrderId = placed.order_id;
          session = await clearPendingConfirmation(userId, session.id);
          emitSession();
          text = `Order ${placed.order_id}: ${placed.status}. Total ₹${placed.total}. Promised ETA ${placed.promised_eta} minutes.`;
          const bridge = createGenieMcpBridge(userId, session);
          try {
            const current = await traceTool('view_cart', () => bridge.call('view_cart'), auditTrace);
            if (current.ok) {
              saved.cart = current.output;
              emit?.('cart', current.output);
            }
          } finally {
            await bridge.close();
          }
          break;
        }
        case 'none': {
          // An unrelated request ends the previous approval, even if it does not edit the cart.
          // If an approval raced with another turn, ask for a fresh state instead of treating it as a new request.
          if (attemptedApproval) {
            text = 'There is no current preview to confirm. Review the chat and preview the cart again if needed.';
            break;
          }
          if (session.pendingConfirmationId) {
            session = await clearPendingConfirmation(userId, session.id);
            emitSession();
          }
          if (input.action === 'reject') {
            text = 'There is no pending order preview to cancel.';
            break;
          }
          const bridge = createGenieMcpBridge(userId, session);
          try {
            const candidates: DishCandidate[] = [];
            const filters = z.object({ exclude_allergens: z.array(z.string()).optional(), max_eta_minutes: z.number().optional(), max_price: z.number().optional() });
            const excludedAllergens = [...session.excludedAllergens];
            let maxEtaMinutes = session.maxEtaMinutes;
            let maxPrice: number | undefined;
            const [allowHosted, profile, suggestions, recent] = await Promise.all([
              hostedAllowance(userId).catch(() => false),
              getProfile(userId).catch(() => null),
              wantsSuggestions(message) ? getSuggestions(userId, session).catch(() => null) : null,
              wantsLatestOrder(message) ? getDb().select({ id: orders.id }).from(orders)
                .where(eq(orders.userId, userId))
                .orderBy(sql`case when ${orders.status} in ('DELIVERED', 'CANCELLED') then 1 else 0 end`, desc(orders.placedAt), desc(orders.id)).limit(1)
                .catch(() => []) : [],
            ]);
            const turn = await runGenieTurn({
              bridge, message, voiceMode: input.voiceMode, constraints: session, history: modelHistory(original.messages),
              signal,
              streamText: emit ? {
                delta: (delta) => { streamed += delta; emit('text_delta', { delta }); },
                reset: () => { streamed = ''; emit('text_reset', {}); },
              } : undefined,
              allowHosted: allowHosted && Boolean(profile),
              resolveNamedOrder: profile ? (restaurant, dish) => resolveNamedOrder(profile.city, restaurant, dish) : undefined,
              suggestions: suggestions?.suggestions, latestOrderId: recent[0]?.id,
              profile: profile ? {
                diet: profile.diet, allergens: profile.allergens, city: profile.city, defaultBudget: profile.defaultBudget,
                hasDeliveryAddress: Boolean(profile.address),
              } : undefined,
              emitTrace: auditTrace,
              onTracked: (id) => { trackedOrderId = id; },
              onDishCandidates: (found, input) => {
                candidates.push(...found);
                const parsed = filters.safeParse(input ?? {}).data;
                excludedAllergens.push(...parsed?.exclude_allergens ?? []);
                maxEtaMinutes = tightenEtaLimit(maxEtaMinutes, parsed?.max_eta_minutes);
                if (parsed?.max_price !== undefined) maxPrice = Math.min(maxPrice ?? Infinity, parsed.max_price);
              },
              emitCart: (cart) => { saved.cart = cart; emit?.('cart', cart); },
              onPreview: async (preview) => {
                session = await setPendingConfirmation(userId, session.id, {
                  confirmationId: preview.confirmation_id, total: preview.total, requiresHighValueAck: preview.requires_high_value_ack,
                });
                saved.preview = preview;
                emitSession();
              },
            });
            text = turn.text;
            const triedCartUpdate = saved.trace.some(({ tool }) => tool === 'add_to_cart');
            if (!triedCartUpdate && !saved.preview && candidates.length) {
              const cards = await verifyDishCards(userId, candidates, { excludedAllergens, maxEtaMinutes, maxPrice }).catch(() => []);
              if (cards.length) {
                saved.uiCards = cards;
                const explanation = text.split(' These alternatives match your filters:', 1)[0].split('\nThese alternatives match your filters:', 1)[0];
                text = explanation !== text ? `${explanation} Here are options that fit your rules.`
                  : cards.some(({ memoryReason }) => memoryReason) ? 'Your usual dishes are below, filtered by your current rules.'
                  : `Here are dishes that fit your rules${cards.every(({ restaurantId }) => restaurantId === cards[0].restaurantId) ? ` from ${cards[0].restaurantName}` : ''}.`;
              }
            }
            saved.provider = turn.provider;
            saved.model = turn.model ?? 'offline';
            saved.fallbackReason = turn.fallbackReason;
            saved.usage = turn.usage;
          } finally {
            await bridge.close();
          }
          break;
        }
      }
    }
  } catch {
    saved.error = signal.aborted ? 'This chat reply was stopped.' : 'Chat could not finish this turn.';
    text = saved.error;
    emit?.('error', { message: saved.error });
  }

  const orderId = saved.placedOrderId ?? trackedOrderId;
  if (orderId) {
    // A failed receipt lookup must never change a committed placement into a failed order.
    saved.orderTracker = await getOrder(userId, orderId).then(trackerSnapshot).catch(() => undefined);
  }
  const db = getDb();
  await db.batch([
    db.insert(chatMessages).values({ id: replyId, sessionId: session.id, role: 'assistant', content: text, traceJson: saved }),
    db.update(chatSessions).set({ updatedAt: sql`greatest(${chatSessions.updatedAt}, now())` })
      .where(and(eq(chatSessions.id, session.id), eq(chatSessions.userId, userId))),
  ]);
  return { state, text, saved, streamed };
}

export async function POST(request: Request): Promise<Response> {
  try {
    const user = await getSessionUser(request);
    if (!user) return jsonError('Unauthorized', 401);
    assertSameOrigin(request);
    const limited = rateLimit('chat', user.userId);
    if (limited) return limited;
    const input = turnInput.parse(await request.json());
    const streaming = input.stream === true || (request.headers.get('Accept') ?? '').split(',').some((entry) => {
      const [type, ...parameters] = entry.toLowerCase().split(';').map((part) => part.trim());
      return type === 'text/event-stream' && !parameters.some((parameter) => /^q=0(?:\.0+)?$/.test(parameter));
    });
    const claim = await claimTurn(user.userId, input);
    if ('conflict' in claim) return jsonError('This request ID belongs to another chat session.', 409);
    if (!claim.claimed) return await replayTurn(claim.session, claim.replyId, request, streaming);
    if (!streaming) {
      const result = await runClaimedTurn(claim.session, claim.replyId, input, request.signal);
      return jsonReply(result.state, result.text, claim.replyId, result.saved);
    }
    // A claim is durable. Finish recording it even if the reader disconnects during the turn.
    return stream(request.signal, async (emit, signal) => {
      const result = await runClaimedTurn(claim.session, claim.replyId, input, signal, emit);
      await emitReply(emit, signal, result.text, claim.replyId, result.saved, result.streamed);
    });
  } catch (error) {
    return failure(error);
  }
}

export async function GET(request: Request): Promise<Response> {
  try {
    const user = await getSessionUser(request);
    if (!user) return jsonError('Unauthorized', 401);
    const id = new URL(request.url).searchParams.get('sessionId');
    const session = await getOrCreateChatSession(user.userId, id === null ? undefined : z.uuid().parse(id));
    const bridge = createGenieMcpBridge(user.userId, session);
    try {
      const cart = await bridge.call('view_cart');
      if (!cart.ok) return jsonError(cart.message, 503);
      const liveCards = await verifyDishCards(user.userId, session.messages.flatMap(({ traceJson }) =>
        storedTurn.safeParse(traceJson).data?.uiCards ?? []), session, 150).catch(() => []);
      const cardsById = new Map(liveCards.map((card) => [card.dishId, card]));
      const messages = session.messages.map(({ traceJson, ...message }) => {
        const turn = storedTurn.safeParse(traceJson);
        const uiCards = turn.data?.uiCards?.flatMap((card): DishCard[] => {
          const live = cardsById.get(card.dishId);
          return live && live.restaurantId === card.restaurantId && live.price === card.price
            ? [{ ...live, memoryReason: card.memoryReason }] : [];
        });
        return {
          ...message,
          traceJson: turn.success ? turn.data.trace : Array.isArray(traceJson) ? traceJson : null,
          ...(turn.success ? {
            provider: turn.data.provider, model: turn.data.model, fallbackReason: turn.data.fallbackReason, preview: turn.data.preview,
            placedOrderId: turn.data.placedOrderId,
            orderTracker: turn.data.orderTracker,
            uiCards: uiCards?.length ? uiCards : undefined,
          } : {}),
        };
      });
      return Response.json({ session: sessionPayload(session), messages, cart: cart.output }, { headers: noStore });
    } finally {
      await bridge.close();
    }
  } catch (error) {
    return failure(error);
  }
}
