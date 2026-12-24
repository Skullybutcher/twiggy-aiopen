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

function headers(index?: number) {
  return {
    'Content-Type': 'application/json',
    ...(index === undefined ? {} : { Cookie: `twiggy_session=${accounts[index].sessionToken}` }),
  };
}

async function turn(index: number, payload: Record<string, unknown>) {
  const response = await POST(new Request(base, {
    method: 'POST', headers: headers(index),
    body: JSON.stringify({ requestId: randomUUID(), ...payload }),
  }));
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toContain('text/event-stream');
  expect(response.headers.get('cache-control')).toBe('no-store');
  const frames = (await response.text()).trim().split('\n\n').map((frame) => {
    const [event, data] = frame.split('\n');
    return { type: event.slice(7), data: JSON.parse(data.slice(6)) };
  });
  const data = (type: string) => frames.find((frame) => frame.type === type)?.data;
  expect(data('done')).toMatchObject({ provider: 'fallback', messageId: expect.any(String) });
  expect(data('error')).toBeUndefined();
  return { session: data('session'), data, frames, reply: frames.filter(({ type }) => type === 'delta').map((frame) => frame.data.text).join('') };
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
    expect(await data.json()).toMatchObject({
      session: { sessionId, pendingConfirmation: null },
      messages: expect.arrayContaining([expect.objectContaining({ role: 'assistant', placedOrderId })]),
      cart: { items: [], total: 0 },
    });
    expect((await GET(new Request(`${base}?sessionId=${sessionId}`, { headers: headers(1) }))).status).toBe(404);
    expect(await getDb().$count(auditLog, and(eq(auditLog.userId, accounts[0].user.id), eq(auditLog.tool, 'place_order')))).toBe(1);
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
      method: 'POST', headers: headers(1), body: JSON.stringify({ sessionId, requestId, message: 'cart' }),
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
