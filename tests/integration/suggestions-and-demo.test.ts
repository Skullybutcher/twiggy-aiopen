import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { loadEnvFile } from 'node:process';
import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { GET as getChat, POST as postChat } from '@/app/api/chat/route';
import { POST as demo } from '@/app/api/demo/route';
import { GET as getProfileRoute } from '@/app/api/profile/route';
import { GET as suggestions } from '@/app/api/suggestions/route';
import { getDb } from '@/db';
import { apiTokens, auditLog, dishes, orderItems, orders, profiles, restaurants, users } from '@/db/schema';
import { clientIp, rateLimit, resetRateLimitsForTests } from '@/lib/rate-limit';
import { getSessionUser } from '@/services/auth';

if (!process.env.DATABASE_URL) {
  const path = ['.env.local', '.env'].find(existsSync);
  if (path) loadEnvFile(path);
}
const base = 'http://localhost:3000';
const ids: string[] = [];
const timeout = 60_000;

function request(path: string, cookie?: string, body?: Record<string, unknown>) {
  return new Request(base + path, {
    method: body ? 'POST' : 'GET',
    headers: { ...(cookie ? { cookie } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}

async function provision() {
  const response = await demo(request('/api/demo', undefined, {}));
  const cookie = response.headers.get('set-cookie')?.split(';', 1)[0] ?? '';
  if (cookie) {
    const session = await getSessionUser(request('/api/chat', cookie));
    if (session) ids.push(session.userId);
  }
  return { response, cookie, id: ids.at(-1)! };
}

async function pastOrder(userId: string, dish: typeof dishes.$inferSelect, placedAt: Date, status = 'DELIVERED') {
  const id = randomUUID();
  const db = getDb();
  await db.batch([
    db.insert(orders).values({
      id, userId, restaurantId: dish.restaurantId, status, total: dish.price,
      address: '15 Tank Bund Road, Hyderabad', promisedEta: 25, placedAt,
    }),
    db.insert(orderItems).values({ orderId: id, dishId: dish.id, name: dish.name, unitPrice: dish.price, quantity: 1 }),
  ]);
}

describe('demo and preference memory with Neon', () => {
  beforeAll(() => {
    vi.stubEnv('GEMINI_API_KEY', '');
    vi.stubEnv('GROQ_API_KEY', '');
  });
  afterAll(async () => {
    resetRateLimitsForTests();
    vi.unstubAllEnvs();
    if (!ids.length) return;
    const db = getDb();
    await db.batch([
      db.delete(auditLog).where(inArray(auditLog.userId, ids)),
      db.delete(orders).where(inArray(orders.userId, ids)),
      db.delete(users).where(inArray(users.id, ids)),
    ]);
    expect(await db.$count(users, inArray(users.id, ids))).toBe(0);
  }, timeout);

  it('issues a normal isolated demo session, protects origin, and rate-limits subsequent requests', async () => {
    resetRateLimitsForTests();
    try {
      const forbidden = new Request(base + '/api/demo', { method: 'POST', headers: { Origin: 'https://other.example' } });
      expect((await demo(forbidden)).status).toBe(403);
      const scope = request('/api/demo', undefined, {});
      for (let index = 0; index < 9; index++) expect(rateLimit('demo', clientIp(scope))).toBeUndefined();
      const { response, cookie, id } = await provision();
      expect(response.status).toBe(201);
      expect(response.headers.get('set-cookie')).toMatch(/HttpOnly/i);
      expect(await response.json()).toEqual({ ok: true, redirectTo: '/chat',
        user: { city: 'Hyderabad', diet: 'veg', allergens: ['peanut'], defaultBudget: 500 } });
      expect(await getDb().$count(apiTokens, eq(apiTokens.userId, id))).toBe(0);
      const profile = await getProfileRoute(request('/api/profile', cookie));
      expect(profile.status).toBe(200);
      expect(await profile.json()).toMatchObject({ userId: id, address: expect.any(String) });
      const chat = await getChat(request('/api/chat', cookie));
      expect(chat.status).toBe(200);
      expect(await chat.json()).toMatchObject({ messages: [], cart: { items: [] } });
      const limited = await demo(scope);
      expect(limited.status).toBe(429);
      expect(limited.headers.get('x-ratelimit-limit')).toBe('10');
      expect(limited.headers.get('retry-after')).toMatch(/^\d+$/);
    } finally { resetRateLimitsForTests(); }
  }, timeout);

  it('ranks only eligible historical dishes for the owner and feeds them to offline Genie', async () => {
    expect((await suggestions(request('/api/suggestions'))).status).toBe(401);
    const owner = await provision(), another = await provision();
    expect(owner.response.status).toBe(201);
    expect(another.response.status).toBe(201);
    const db = getDb();
    const catalogue = await db.select({ dish: dishes, open: restaurants.isOpen }).from(dishes)
      .innerJoin(restaurants, eq(restaurants.id, dishes.restaurantId))
      .where(and(eq(restaurants.city, 'Hyderabad'), eq(dishes.vegType, 'veg'))).orderBy(dishes.id);
    const open = catalogue.filter(({ dish, open }) =>
      open && dish.price <= 500 && !dish.allergens.includes('peanut'));
    const first = open.find(({ dish }) => !dish.jainFriendly && dish.allergens.length)?.dish;
    const second = open.find(({ dish }) => dish.id !== first?.id)?.dish;
    const third = open.find(({ dish }) => dish.id !== first?.id && dish.id !== second?.id)?.dish;
    const closed = catalogue.find(({ dish, open }) => !open && dish.price <= 500 && !dish.allergens.includes('peanut'))?.dish;
    if (!first || !second || !third || !closed) throw new Error('Missing open or closed Hyderabad catalogue fixtures');
    await pastOrder(owner.id, first, new Date(1000));
    await pastOrder(owner.id, first, new Date(2000));
    await pastOrder(owner.id, second, new Date(5000));
    await pastOrder(owner.id, third, new Date(4000));
    await pastOrder(owner.id, closed, new Date(6000));
    await pastOrder(owner.id, second, new Date(7000), 'CANCELLED');
    await pastOrder(another.id, second, new Date(8000));
    const read = async (cookie = owner.cookie) => {
      const response = await suggestions(request('/api/suggestions', cookie));
      expect(response.status).toBe(200);
      return await response.json() as { suggestions: Array<{ dishId: string; timesOrdered: number }>; basedOnOrders: number };
    };
    expect(await read()).toMatchObject({ basedOnOrders: 5, suggestions: [
      { dishId: first.id, timesOrdered: 2 }, { dishId: second.id, timesOrdered: 1 }, { dishId: third.id, timesOrdered: 1 },
    ] });
    expect(await read(another.cookie)).toMatchObject({ basedOnOrders: 1, suggestions: [{ dishId: second.id, timesOrdered: 1 }] });
    const turn = await postChat(request('/api/chat', owner.cookie, { message: 'order my usual', requestId: randomUUID() }));
    expect(turn.status).toBe(200);
    const output = await turn.text();
    expect(output).toContain(first.id);
    expect(output).toContain('Your usual dishes');
    expect(output).not.toContain('place_order');

    await db.update(profiles).set({ allergens: ['peanut', first.allergens[0]] }).where(eq(profiles.userId, owner.id));
    expect((await read()).suggestions.map(({ dishId }) => dishId)).not.toContain(first.id);
    await db.update(profiles).set({ allergens: ['peanut'], diet: 'jain' }).where(eq(profiles.userId, owner.id));
    expect((await read()).suggestions.map(({ dishId }) => dishId)).not.toContain(first.id);
    await db.update(profiles).set({ diet: 'veg', city: 'Pune' }).where(eq(profiles.userId, owner.id));
    expect((await read()).suggestions).toEqual([]);
  }, timeout);
});
