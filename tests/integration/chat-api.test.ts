import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { loadEnvFile } from 'node:process';
import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { GET, POST } from '@/app/api/chat/route';
import * as mcpRoute from '@/app/mcp/route';
import { getDb } from '@/db';
import { auditLog, carts, confirmations, orders, profiles, users, userTasteProfiles } from '@/db/schema';
import { signup } from '@/services/auth';
import { clearCart } from '@/services/cart';
import { getOrCreateChatSession } from '@/services/chat-session';

if (!process.env.DATABASE_URL) {
  const path = ['.env.local', '.env'].find(existsSync);
  if (path) loadEnvFile(path);
}

const base = 'http://localhost:3000/api/chat';
const emails = Array.from({ length: 3 }, () => `api-chat-${randomUUID()}@example.com`);
const accounts: Awaited<ReturnType<typeof signup>>[] = [];
const timeout = 60000;

function groqChunk(delta: object, finish_reason: string | null = null) {
  return `data: ${JSON.stringify({ id: 'test-completion', object: 'chat.completion.chunk', created: 1,
    model: 'openai/gpt-oss-120b', choices: [{ index: 0, delta, finish_reason }],
  })}\n\n`;
}

function headers(index?: number) {
  return {
    'Content-Type': 'application/json',
    ...(index === undefined ? {} : { Cookie: `twiggy_session=${accounts[index].sessionToken}` }),
  };
}

async function turn(index: number, payload: Record<string, unknown>, provider = 'fallback') {
  const response = await POST(new Request(base, {
    method: 'POST', headers: { ...headers(index), Accept: 'text/event-stream' },
    body: JSON.stringify({ requestId: randomUUID(), ...payload }),
  }));
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toContain('text/event-stream');
  expect(response.headers.get('cache-control')).toBe('no-cache, no-transform');
  expect(response.headers.get('x-accel-buffering')).toBe('no');
  expect(response.headers.get('connection')).toBe('keep-alive');
  const wire = (await response.text()).trim().split('\n\n').map((frame) => {
    const [event, data] = frame.split('\n');
    return { type: event.slice(7), data: JSON.parse(data.slice(6)) };
  });
  const frames = wire.flatMap(({ type, data }) => {
    if (type === 'tool_start' || type === 'tool_result') return [{ type: 'trace', data: { ...data, tool: data.name, status: data.outcome ?? 'running' } }];
    if (type === 'text_delta') return [{ type: 'delta', data: { text: data.delta } }];
    if (type === 'done' && data.approvalGate) return [{ type: 'preview', data: data.approvalGate }, { type, data }];
    return [{ type, data }];
  });
  const data = (type: string) => frames.find((frame) => frame.type === type)?.data;
  expect(data('done')).toMatchObject({ provider, messageId: expect.any(String) });
  expect(data('error')).toBeUndefined();
  const reply = frames.reduce((text, frame) => frame.type === 'text_reset' ? '' : frame.type === 'delta' ? text + frame.data.text : text, '');
  return { session: data('session'), data, frames, wire, reply };
}

async function countOrders(index: number) {
  return getDb().$count(orders, eq(orders.userId, accounts[index].user.id));
}

describe('Genie chat API with the offline provider and real MCP', () => {
  beforeAll(async () => {
    vi.stubEnv('GEMINI_API_KEY', '');
    vi.stubEnv('GROQ_API_KEY', '');
    for (const email of emails) accounts.push(await signup(email, 'chat-api-test-password'));
    await getDb().update(profiles).set({
      city: 'Bengaluru', lat: 13.04221, lng: 77.61355, defaultBudget: 5000,
    }).where(inArray(profiles.userId, accounts.map(({ user }) => user.id)));
  }, timeout);

  afterAll(async () => {
    vi.unstubAllEnvs();
    const db = getDb();
    const ids = (await db.select({ id: users.id }).from(users).where(inArray(users.email, emails))).map(({ id }) => id);
    if (!ids.length) return;
    await db.batch([
      db.delete(auditLog).where(inArray(auditLog.userId, ids)),
      db.delete(confirmations).where(inArray(confirmations.userId, ids)),
      db.delete(orders).where(inArray(orders.userId, ids)),
      db.delete(carts).where(inArray(carts.userId, ids)),
      db.delete(users).where(inArray(users.id, ids)),
    ]);
  }, timeout);

  it('requires a session cookie and protects POST against cross-origin requests', async () => {
    expect((await GET(new Request(base))).status).toBe(401);
    expect((await POST(new Request(base, { method: 'POST', body: '{}' }))).status).toBe(401);
    const crossOrigin = new Request(base, {
      method: 'POST', headers: { ...headers(0), Origin: 'https://other.example' }, body: JSON.stringify({ message: 'cart' }),
    });
    expect((await POST(crossOrigin)).status).toBe(403);
  }, timeout);

  it('adds and previews a named dish at the requested restaurant without placing an order', async () => {
    const userId = accounts[2].user.id;
    await getDb().update(profiles).set({ city: 'Hyderabad', lat: 17.385, lng: 78.4867 })
      .where(eq(profiles.userId, userId));
    try {
      const result = await turn(2, { message: 'order veg biryani from tiffin express' });
      expect(result.data('preview')).toMatchObject({
        restaurant: { id: 'R076' },
        items: [{ name: expect.stringMatching(/veg.*biryani/i), quantity: 1 }],
      });
      expect(result.reply).toMatch(/confirm/i);
      expect(await countOrders(2)).toBe(0);
    } finally {
      await clearCart(userId);
      await getDb().update(profiles).set({ city: 'Bengaluru', lat: 13.04221, lng: 77.61355 })
        .where(eq(profiles.userId, userId));
    }
  }, timeout);

  it('searches, adds, previews, places only after yes, and reloads owner-scoped history', async () => {
    const search = await turn(0, { message: 'search Chaat Hub 1' });
    const sessionId = search.session.sessionId;
    expect(search.frames).toContainEqual(expect.objectContaining({
      type: 'trace', data: expect.objectContaining({ tool: 'search_restaurants', status: 'ok' }),
    }));
    expect(search.reply).toContain('Chaat Hub 1');
    expect(search.data('done').uiCards).toEqual(expect.arrayContaining([expect.objectContaining({ restaurantId: 'R001', open: true })]));
    const events = search.wire.map(({ type }) => type);
    expect(search.wire[0]).toEqual({ type: 'status', data: { phase: 'thinking' } });
    const ordered = ['tool_start', 'tool_result', 'ui_cards', 'text_delta', 'done'].map((type) => events.indexOf(type));
    expect(ordered.every((index, i) => index >= 0 && (i === 0 || index > ordered[i - 1]))).toBe(true);
    expect(JSON.stringify(search.frames)).not.toMatch(/description(?:Raw|_raw)|tokenHash/);
    const added = await turn(0, { sessionId, message: 'add D0003' });
    expect(added.data('cart')).toMatchObject({ total: 343, items: [{ dishId: 'D0003', quantity: 1 }] });
    const preview = await turn(0, { sessionId, message: 'preview' });
    expect(preview.data('preview')).toMatchObject({
      total: 343, eta_minutes: 10, safety_receipt: { allergens_checked: [], warnings: expect.any(Array) },
    });
    expect(preview.reply).toMatch(/confirm/i);
    expect(await countOrders(0)).toBe(0);
    const placed = await turn(0, { sessionId, message: 'yes' });
    expect(placed.frames).toContainEqual(expect.objectContaining({
      type: 'trace', data: expect.objectContaining({ tool: 'place_order', status: 'ok' }),
    }));
    expect(placed.reply).toMatch(/PLACED/);
    expect(placed.reply).toContain('₹343');
    const placedOrderId = placed.data('done').placedOrderId;
    expect(placed.data('done').orderTracker).toMatchObject({ orderId: placedOrderId, total: 343, restaurantName: 'Chaat Hub 1' });
    const tracked = await turn(0, { sessionId, message: 'Track my order' });
    expect(tracked.data('done').orderTracker).toMatchObject({ orderId: placedOrderId, total: 343 });
    expect(tracked.data('done').toolTrace).toEqual([expect.objectContaining({ tool: 'track_order', status: 'ok' })]);
    const json = await POST(new Request(base, { method: 'POST', headers: headers(0),
      body: JSON.stringify({ sessionId, message: "Where’s my order?" }) }));
    expect(await json.json()).toMatchObject({ orderTracker: { orderId: placedOrderId } });
    expect(placedOrderId).toMatch(/^[0-9a-f-]{36}$/);
    expect(placed.reply).toContain(placedOrderId);
    expect(await countOrders(0)).toBe(1);
    const [taste] = await getDb().select().from(userTasteProfiles).where(eq(userTasteProfiles.userId, accounts[0].user.id));
    expect(taste).toMatchObject({ basedOnOrders: 1, summary: { topDishes: [{ dishId: 'D0003', count: 1 }], avgItemPrice: 343 } });
    const personal = await turn(0, { sessionId, message: 'What should I eat?' });
    expect(personal.frames).toContainEqual(expect.objectContaining({
      type: 'trace', data: expect.objectContaining({ tool: 'get_personalized_recommendations', status: 'ok' }),
    }));
    expect(personal.data('done').uiCards).toEqual([expect.objectContaining({
      dishId: 'D0003', price: 343, memoryReason: expect.stringMatching(/^Because you ordered .+ 1×$/),
    })]);
    const data = await GET(new Request(`${base}?sessionId=${sessionId}`, { headers: headers(0) }));
    const history = await data.json();
    expect(history).toMatchObject({
      session: { sessionId, pendingConfirmation: null },
      cart: { items: [], total: 0 },
    });
    expect(history.messages).toContainEqual(expect.objectContaining({
      role: 'assistant', placedOrderId, orderTracker: expect.objectContaining({ orderId: placedOrderId }),
    }));
    expect((await GET(new Request(`${base}?sessionId=${sessionId}`, { headers: headers(1) }))).status).toBe(404);
    expect(await getDb().$count(auditLog, and(eq(auditLog.userId, accounts[0].user.id), eq(auditLog.tool, 'place_order')))).toBe(1);
  }, timeout);

  it('returns JSON by default and streams a replay only when explicitly requested', async () => {
    const body = { message: 'search Chaat Hub 1', requestId: randomUUID() };
    const response = await POST(new Request(base, { method: 'POST', headers: headers(2), body: JSON.stringify(body) }));
    expect(response.headers.get('content-type')).toContain('application/json');
    const json = await response.json();
    expect(json).toMatchObject({ text: expect.stringContaining('Chaat Hub 1'), provider: 'fallback', model: 'offline',
      toolTrace: [expect.objectContaining({ tool: 'search_restaurants', status: 'ok' })], uiCards: expect.any(Array) });
    const replay = await POST(new Request(base, { method: 'POST', headers: headers(2), body: JSON.stringify({ ...body, stream: true }) }));
    expect(replay.headers.get('content-type')).toContain('text/event-stream');
    expect(await replay.text()).toContain(json.messageId);
  }, timeout);

  it('fails over from Gemini 503s to a streaming Groq reply using the same turn', async () => {
    vi.stubEnv('GEMINI_API_KEY', 'test-gemini-key');
    vi.stubEnv('GROQ_API_KEY', 'test-groq-key');
    const originalFetch = globalThis.fetch;
    const providers: string[] = [];
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, options?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.hostname === 'generativelanguage.googleapis.com') {
        providers.push('gemini');
        return Response.json({ error: { code: 503, status: 'UNAVAILABLE', message: 'overloaded' } }, { status: 503 });
      }
      if (url.hostname !== 'api.groq.com') return originalFetch(input, options);
      providers.push('groq');
      expect(JSON.parse(String(options?.body)).stream).toBe(true);
      return new Response(groqChunk({ content: 'I can help you choose dinner. ' }) + groqChunk({ content: 'What sounds good?' }) +
        groqChunk({}, 'stop') + 'data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
    });
    try {
      const result = await turn(2, { message: 'Hello' }, 'groq');
      expect(providers).toEqual(['gemini', 'gemini', 'gemini', 'groq']);
      expect(result.reply).toBe('I can help you choose dinner. What sounds good?');
      expect(result.wire.filter(({ type }) => type === 'text_delta').length).toBeGreaterThan(1);
      expect(result.data('done')).toMatchObject({ model: 'openai/gpt-oss-120b', fallbackReason: expect.stringContaining('503') });
    } finally {
      vi.unstubAllGlobals();
      vi.stubEnv('GEMINI_API_KEY', '');
      vi.stubEnv('GROQ_API_KEY', '');
    }
  }, timeout);

  it('clears checked partial text when a hosted response fails mid-stream', async () => {
    vi.stubEnv('GROQ_API_KEY', 'test-groq-key');
    const originalFetch = globalThis.fetch;
    const encoder = new TextEncoder();
    const failProvider = Promise.withResolvers<void>();
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, options?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.hostname !== 'api.groq.com') return originalFetch(input, options);
      return new Response(new ReadableStream<Uint8Array>({
        async start(controller) {
          controller.enqueue(encoder.encode(groqChunk({ content: 'I have a suggestion. ' })));
          await failProvider.promise;
          controller.error(new Error('Provider disconnected'));
        },
      }), { headers: { 'Content-Type': 'text/event-stream' } });
    });
    try {
      const response = await POST(new Request(base, {
        method: 'POST', headers: headers(2), body: JSON.stringify({ message: 'Hello', stream: true }),
      }));
      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      let wire = '';
      while (!wire.includes('I have a suggestion.')) {
        const chunk = await reader.read();
        if (chunk.done) throw new Error('The first checked sentence did not stream before the provider finished');
        wire += decoder.decode(chunk.value, { stream: true });
      }
      failProvider.resolve();
      for (;;) {
        const chunk = await reader.read();
        wire += decoder.decode(chunk.value, { stream: !chunk.done });
        if (chunk.done) break;
      }
      expect(wire.indexOf('event: text_reset')).toBeGreaterThan(wire.indexOf('I have a suggestion.'));
      expect(wire).toContain('"provider":"fallback"');
      expect(wire).toContain('event: done');
    } finally {
      failProvider.resolve();
      vi.unstubAllGlobals();
      vi.stubEnv('GROQ_API_KEY', '');
    }
  }, timeout);

  it('aborts the provider when the reader cancels and records a settled reply for the request ID', async () => {
    vi.stubEnv('GROQ_API_KEY', 'test-groq-key');
    const originalFetch = globalThis.fetch;
    const entered = Promise.withResolvers<void>();
    const aborted = Promise.withResolvers<void>();
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, options?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.hostname !== 'api.groq.com') return originalFetch(input, options);
      return new Promise<Response>((_, reject) => {
        const onAbort = () => { aborted.resolve(); reject(options?.signal?.reason); };
        if (options?.signal?.aborted) onAbort();
        else options?.signal?.addEventListener('abort', onAbort, { once: true });
        entered.resolve();
      });
    });
    const body = { message: 'Hello', requestId: randomUUID() };
    const send = (stream: boolean) => POST(new Request(base, {
      method: 'POST', headers: headers(2), body: JSON.stringify({ ...body, stream }),
    }));
    try {
      const response = await send(true);
      const reader = response.body!.getReader();
      expect(new TextDecoder().decode((await reader.read()).value)).toContain('event: status');
      await entered.promise;
      await reader.cancel();
      await aborted.promise;
      let replay = await send(false);
      for (let attempt = 0; replay.status === 409 && attempt < 10; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        replay = await send(false);
      }
      expect(replay.status).toBe(200);
      expect(await replay.json()).toMatchObject({ error: 'This chat reply was stopped.' });
    } finally {
      vi.unstubAllGlobals();
      vi.stubEnv('GROQ_API_KEY', '');
    }
  }, timeout);

  it('keeps a general profile question as text without issuing dish discovery', async () => {
    const result = await turn(2, { message: 'Hey, what are my active diet and allergen rules?' });
    expect(result.reply).toContain('Your diet is veg');
    expect(result.data('done').uiCards).toBeUndefined();
    expect(result.frames.some(({ type }) => type === 'trace')).toBe(false);
  }, timeout);

  it('replays the first high-value prompt without placing, then accepts a fresh approval', async () => {
    const { session } = await turn(1, { message: 'add D0003 x7' });
    const sessionId = session.sessionId;
    const preview = await turn(1, { sessionId, message: 'preview' });
    expect(preview.data('preview')).toMatchObject({ total: 2401, requires_high_value_ack: true });
    const approval = { sessionId, message: 'yes', requestId: randomUUID() };
    const first = await turn(1, approval);
    expect(first.reply).toMatch(/confirm again/i);
    const replay = await turn(1, approval);
    expect(replay.reply).toBe(first.reply);
    expect(replay.data('done').messageId).toBe(first.data('done').messageId);
    expect(await countOrders(1)).toBe(0);
    const missingId = await turn(1, { sessionId, message: 'yes', requestId: undefined });
    expect(missingId.reply).toMatch(/request ID/i);
    expect(await countOrders(1)).toBe(0);
    const second = await turn(1, { sessionId, message: 'yes' });
    expect(second.reply).toMatch(/PLACED/);
    expect(await countOrders(1)).toBe(1);
  }, timeout);

  it('serializes turns for the same session while a tool call is in flight', async () => {
    const { id: sessionId } = await getOrCreateChatSession(accounts[1].user.id);
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const original = mcpRoute.POST;
    let held = false;
    const spy = vi.spyOn(mcpRoute, 'POST').mockImplementation(async (request) => {
      if (!held) {
        held = true;
        entered.resolve();
        await release.promise;
      }
      return original(request);
    });
    const send = (requestId: string) => POST(new Request(base, {
      method: 'POST', headers: { ...headers(1), Accept: 'text/event-stream' }, body: JSON.stringify({ sessionId, requestId, message: 'cart' }),
    }));
    const requestId = randomUUID();
    const first = await send(requestId);
    try {
      const gate = AbortSignal.timeout(5000);
      await Promise.race([entered.promise, new Promise<never>((_, reject) => {
        gate.addEventListener('abort', () => reject(gate.reason), { once: true });
      })]);
      expect((await send(requestId)).status).toBe(409);
      expect((await send(randomUUID())).status).toBe(409);
    } finally {
      release.resolve();
      await first.text();
      spy.mockRestore();
    }
  }, timeout);

  it('resends conversation allergens on a later replacement even with an unrestricted profile', async () => {
    const first = await turn(2, { message: 'no peanuts' });
    expect(first.session.excludedAllergens).toEqual(['peanut']);
    const sessionId = first.session.sessionId;
    await turn(2, { sessionId, message: 'add D0003' });
    const refused = await turn(2, { sessionId, message: 'add D0010, replace cart' });
    expect(refused.frames).toContainEqual(expect.objectContaining({
      type: 'trace', data: expect.objectContaining({ tool: 'add_to_cart', status: 'blocked', reasonCode: 'ALLERGEN_CONFLICT' }),
    }));
    const reloaded = await GET(new Request(`${base}?sessionId=${sessionId}`, { headers: headers(2) }));
    expect(await reloaded.json()).toMatchObject({
      session: { excludedAllergens: ['peanut'] }, cart: { items: [{ dishId: 'D0003' }] },
    });
  }, timeout);

  it('rechecks a new conversation allergen against an existing cart before preview', async () => {
    await clearCart(accounts[2].user.id);
    const first = await turn(2, { message: 'add D0010' });
    const sessionId = first.session.sessionId;
    expect(first.data('cart')).toMatchObject({ items: [{ dishId: 'D0010' }] });
    await turn(2, { sessionId, message: 'no peanuts' });
    const preview = await turn(2, { sessionId, message: 'preview' });
    expect(preview.data('preview')).toBeUndefined();
    expect(preview.frames).toContainEqual(expect.objectContaining({
      type: 'trace', data: expect.objectContaining({ tool: 'add_to_cart', reasonCode: 'ALLERGEN_CONFLICT' }),
    }));
  }, timeout);
});
