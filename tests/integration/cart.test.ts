import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { loadEnvFile } from 'node:process';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { getDb } from '@/db';
import { carts, profiles, users } from '@/db/schema';
import { signup } from '@/services/auth';
import { createApiToken } from '@/services/tokens';
import { clearCart, GuardrailError, setCartItem, viewCart } from '@/services/cart';
import { GET, POST, PATCH, DELETE } from '@/app/api/cart/route';

if (!process.env.DATABASE_URL) {
  const path = ['.env.local', '.env'].find((file) => existsSync(file));
  if (path) loadEnvFile(path);
}
const root = existsSync('data/restaurants.json') ? 'data' : 'data/twiggy_genie_v1';
type Restaurant = { id: string; is_open: boolean; open_hours: string; lat: number; lng: number; city: string };
type Dish = { id: string; restaurant_id: string; price: number; veg_type: string; jain_friendly: boolean; allergens: string[]; prep_minutes: number };
const restaurantData: Restaurant[] = JSON.parse(readFileSync(`${root}/restaurants.json`, 'utf8'));
const dishData: Dish[] = JSON.parse(readFileSync(`${root}/dishes.json`, 'utf8'));
const restaurant = restaurantData.find((row) => row.id === 'R001')!;
const safe = dishData.find((row) => row.id === 'D0001')!;
const another = dishData.find((row) => row.id === 'D0003')!;
const peanut = dishData.find((row) => row.restaurant_id === restaurant.id && row.allergens.includes('peanut'))!;
const nonveg = dishData.find((row) => row.restaurant_id === restaurant.id && row.veg_type === 'nonveg' && !row.allergens.includes('peanut'))!;
const gluten = dishData.find((row) => row.restaurant_id === restaurant.id && row.veg_type === 'veg' && row.allergens.includes('gluten') && !row.allergens.includes('peanut'))!;
const closedRestaurant = restaurantData.find((row) => !row.is_open)!;
const closedDish = dishData.find((row) => row.restaurant_id === closedRestaurant.id)!;
const secondRestaurant = restaurantData.find((row) => row.id !== restaurant.id && row.city === restaurant.city && row.is_open && row.open_hours === '10:00-23:00' && dishData.some((dish) => dish.restaurant_id === row.id && dish.veg_type === 'veg' && !dish.allergens.includes('peanut')))!;
const secondDish = dishData.find((row) => row.restaurant_id === secondRestaurant.id && row.veg_type === 'veg' && !row.allergens.includes('peanut'))!;
const now = new Date('2026-12-21T07:00:00Z');
const emails = [`cart-${randomUUID()}@example.com`, `cart-${randomUUID()}@example.com`];
let a: Awaited<ReturnType<typeof signup>>;
let b: Awaited<ReturnType<typeof signup>>;
let bearerA = '';
let bearerB = '';
function request(method: string, body?: unknown, auth: 'session' | 'bearer' | 'b' | 'none' = 'bearer', query = '', origin?: string) {
  return new Request(`http://localhost:3000/api/cart${query}`, {
    method, headers: {
      'content-type': 'application/json',
      ...(auth === 'session' ? { cookie: `twiggy_session=${a.sessionToken}` } : auth === 'none' ? {} : { authorization: `Bearer ${auth === 'b' ? bearerB : bearerA}` }),
      ...(origin ? { origin } : {}),
    }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
function noDescriptions(value: unknown): void {
  if (Array.isArray(value)) { value.forEach(noDescriptions); return; }
  if (value && typeof value === 'object') {
    for (const key of ['descriptionRaw', 'description', 'description_raw']) expect(Object.hasOwn(value, key)).toBe(false);
    Object.values(value).forEach(noDescriptions);
  }
}

describe('guarded cart with Neon', () => {
  beforeAll(async () => {
    // Freeze only Date: network and bcrypt timers continue running normally.
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(now);
    a = await signup(emails[0], 'cart-integration-password');
    b = await signup(emails[1], 'cart-integration-password');
    await getDb().update(profiles).set({ diet: 'veg', allergens: ['peanut'], city: restaurant.city, lat: restaurant.lat, lng: restaurant.lng, defaultBudget: 5000 }).where(inArray(profiles.userId, [a.user.id, b.user.id]));
    bearerA = (await createApiToken(a.user.id, { label: 'cart-a' })).token;
    bearerB = (await createApiToken(b.user.id, { label: 'cart-b' })).token;
  }, 30000);
  afterAll(async () => {
    try {
      const ids = (await getDb().select({ id: users.id }).from(users).where(inArray(users.email, emails))).map((row) => row.id);
      if (ids.length) await getDb().delete(carts).where(inArray(carts.userId, ids));
      await getDb().delete(users).where(inArray(users.email, emails));
      expect(await getDb().select({ id: users.id }).from(users).where(inArray(users.email, emails))).toHaveLength(0);
      if (ids.length) expect(await getDb().select({ id: carts.id }).from(carts).where(inArray(carts.userId, ids))).toHaveLength(0);
    } finally { vi.useRealTimers(); }
  }, 30000);

  it('requires authentication on all four methods', async () => {
    for (const handler of [GET, POST, PATCH, DELETE]) expect((await handler(request(handler === GET ? 'GET' : 'POST', undefined, 'none'))).status).toBe(401);
  });

  it('does not create a cart when the first add is refused', async () => {
    const response = await POST(request('POST', { dishId: closedDish.id, quantity: 1 }, 'b'));
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ error: { reasonCode: 'RESTAURANT_CLOSED' } });
    expect(await getDb().select().from(carts).where(eq(carts.userId, b.user.id))).toHaveLength(0);
  }, 30000);

  it('adds, views, updates, removes, and increments versions with set-quantity semantics', async () => {
    expect(await viewCart(a.user.id, now)).toMatchObject({ cartId: null, version: 0, restaurant: null, items: [], total: 0 });
    const added = await POST(request('POST', { dishId: safe.id, quantity: 1, maxTotal: 1000 }, 'session'));
    expect(added.status).toBe(200); const first = await added.json();
    expect(first.version).toBe(1); expect(first.total).toBe(safe.price); expect(first.budgetCap).toBe(1000);
    expect(first.etaMinutes).toBe(safe.prep_minutes); noDescriptions(first);
    const updated = await PATCH(request('PATCH', { dishId: safe.id, quantity: 2 }));
    expect(updated.status).toBe(200); const second = await updated.json();
    expect(second.version).toBe(first.version + 1); expect(second.total).toBe(safe.price * 2);
    expect(second.items).toHaveLength(1); expect(second.items[0]).toMatchObject({ dishId: safe.id, quantity: 2, unitPrice: safe.price, subtotal: safe.price * 2 });
    const viewed = await GET(request('GET')); expect(viewed.status).toBe(200); expect(await viewed.json()).toEqual(second);
    const removed = await setCartItem(a.user.id, { dishId: safe.id, quantity: 0 }, new Date('2026-12-21T20:00:00Z'));
    expect(removed).toMatchObject({ version: second.version + 1, restaurant: null, budgetCap: null, items: [], total: 0 });
  }, 60000);

  it('maps safety refusals to 422 and persists only newly supplied exclusions', async () => {
    const before = await viewCart(a.user.id, now);
    for (const [dishId, reasonCode, extra] of [
      [closedDish.id, 'RESTAURANT_CLOSED', {}], [peanut.id, 'ALLERGEN_CONFLICT', {}],
      [nonveg.id, 'DIET_CONFLICT', {}], [gluten.id, 'ALLERGEN_CONFLICT', { extraAllergens: ['WHEAT'] }],
    ] as const) {
      const response = await POST(request('POST', { dishId, quantity: 1, ...extra }));
      expect(response.status).toBe(422); expect(await response.json()).toMatchObject({ error: { reasonCode } });
    }
    await getDb().update(profiles).set({ diet: 'jain' }).where(eq(profiles.userId, a.user.id));
    try {
      const response = await POST(request('POST', { dishId: safe.id, quantity: 1 }));
      expect(response.status).toBe(422); expect(await response.json()).toMatchObject({ error: { reasonCode: 'DIET_CONFLICT' } });
    } finally { await getDb().update(profiles).set({ diet: 'veg' }).where(eq(profiles.userId, a.user.id)); }
    expect(await viewCart(a.user.id, now)).toEqual({ ...before, excludedAllergens: ['gluten'], version: before.version + 1 });
    await clearCart(a.user.id);
  }, 60000);

  it('enforces budget shortfalls and keeps the existing cap on ordinary adds', async () => {
    const cart = await setCartItem(a.user.id, { dishId: safe.id, quantity: 1, maxTotal: 600 }, now);
    const response = await PATCH(request('PATCH', { dishId: safe.id, quantity: 2 }));
    expect(response.status).toBe(422); expect(await response.json()).toEqual({ error: { reasonCode: 'BUDGET_EXCEEDED', message: expect.any(String), details: { projectedTotal: safe.price * 2, cap: 600, shortfall: safe.price * 2 - 600 } } });
    await expect(setCartItem(a.user.id, { dishId: another.id, quantity: 1 }, now)).rejects.toBeInstanceOf(GuardrailError);
    expect(await viewCart(a.user.id, now)).toEqual(cart);
    const raised = await setCartItem(a.user.id, { dishId: safe.id, quantity: 2, maxTotal: 1000 }, now);
    expect(raised.budgetCap).toBe(1000); expect(raised.total).toBe(safe.price * 2);
  }, 60000);

  it('requires explicit restaurant replacement, atomically clearing old items', async () => {
    const before = await viewCart(a.user.id, now);
    const refusal = await POST(request('POST', { dishId: secondDish.id, quantity: 1 }));
    expect(refusal.status).toBe(422); expect(await refusal.json()).toMatchObject({ error: { reasonCode: 'CART_CONFLICT' } });
    expect(await viewCart(a.user.id, now)).toEqual(before);
    const changed = await setCartItem(a.user.id, { dishId: secondDish.id, quantity: 1, replaceCart: true }, now);
    expect(changed.version).toBe(before.version + 1); expect(changed.restaurant?.id).toBe(secondRestaurant.id);
    expect(changed.items.map((item) => item.dishId)).toEqual([secondDish.id]); expect(changed.total).toBe(secondDish.price);
    noDescriptions(changed);
  }, 60000);

  it('keeps carts isolated and supports item-specific DELETE and clearing', async () => {
    const beforeA = await viewCart(a.user.id, now);
    const beforeB = await viewCart(b.user.id, now); expect(beforeB.items).toEqual([]);
    await setCartItem(b.user.id, { dishId: safe.id, quantity: 1 }, now);
    const bView = await GET(request('GET', undefined, 'b')); expect((await bView.json()).cartId === beforeA.cartId).toBe(false);
    expect(await viewCart(a.user.id, now)).toEqual(beforeA);
    expect((await POST(request('POST', { dishId: safe.id, quantity: 1, userId: b.user.id }))).status).toBe(400);
    const deleted = await DELETE(request('DELETE', undefined, 'bearer', `?dishId=${secondDish.id}`));
    expect(deleted.status).toBe(200); const empty = await deleted.json();
    expect(empty).toMatchObject({ items: [], total: 0, restaurant: null, budgetCap: null, version: beforeA.version + 1 });
    const cleared = await DELETE(request('DELETE')); expect(cleared.status).toBe(200);
    expect((await cleared.json()).version).toBe(empty.version + 1);
    expect((await viewCart(b.user.id, now)).items).toHaveLength(1);
  }, 60000);

  it('checks session origins but permits external authenticated bearer requests', async () => {
    for (const handler of [POST, PATCH, DELETE]) {
      const response = await handler(request('POST', { dishId: safe.id, quantity: 1 }, 'session', '', 'https://external.example'));
      expect(response.status).toBe(403);
    }
    const hybrid = request('POST', { dishId: safe.id, quantity: 1 }, 'session', '', 'https://external.example');
    hybrid.headers.set('authorization', 'Bearer invalid');
    expect((await POST(hybrid)).status).toBe(403);
    const allowed = await POST(request('POST', { dishId: safe.id, quantity: 1, maxTotal: 5000 }, 'bearer', '', 'https://external.example'));
    expect(allowed.status).toBe(200);
    const cleared = await clearCart(a.user.id); expect(cleared.items).toEqual([]);
  }, 30000);

  it('surfaces high-value acknowledgement and rechecks changed profile restrictions on view', async () => {
    const large = await setCartItem(a.user.id, { dishId: safe.id, quantity: 7, maxTotal: 5000 }, now);
    expect(large.requiresHighValueAck).toBe(true); expect(large.total).toBe(safe.price * 7);
    await getDb().update(profiles).set({ diet: 'jain' }).where(eq(profiles.userId, a.user.id));
    try { expect((await viewCart(a.user.id, now)).warnings.length).toBeGreaterThan(0); }
    finally { await getDb().update(profiles).set({ diet: 'veg' }).where(eq(profiles.userId, a.user.id)); }
    await clearCart(a.user.id);
  }, 30000);

  for (const initiallyMissing of [false, true]) {
    it(`concurrent adds cannot exceed the cap (missing cart=${initiallyMissing})`, async () => {
      if (initiallyMissing) await getDb().delete(carts).where(eq(carts.userId, a.user.id));
      else await clearCart(a.user.id);
      const cap = safe.price + another.price - 1;
      const results = await Promise.allSettled([
        setCartItem(a.user.id, { dishId: safe.id, quantity: 1, maxTotal: cap }, now),
        setCartItem(a.user.id, { dishId: another.id, quantity: 1, maxTotal: cap }, now),
      ]);
      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      const failure = results.find((result) => result.status === 'rejected');
      expect(failure?.status === 'rejected' && failure.reason instanceof GuardrailError).toBe(true);
      const cart = await viewCart(a.user.id, now); expect(cart.items).toHaveLength(1); expect(cart.total).toBeLessThanOrEqual(cap);
      await clearCart(a.user.id);
    }, 60000);
  }

  it('returns 400/404 for invalid input and unknown dishes without mutation', async () => {
    const before = await viewCart(a.user.id, now);
    for (const body of [{ dishId: safe.id, quantity: -1 }, { dishId: safe.id, quantity: 21 }, { dishId: safe.id, quantity: 1.5 }, { dishId: safe.id, quantity: 1, maxTotal: 0 }]) {
      expect((await POST(request('POST', body))).status).toBe(400);
    }
    const malformed = new Request('http://localhost:3000/api/cart', { method: 'POST', headers: { authorization: `Bearer ${bearerA}` }, body: '{' });
    expect((await POST(malformed)).status).toBe(400);
    expect((await DELETE(request('DELETE', undefined, 'bearer', '?dishId='))).status).toBe(400);
    expect((await POST(request('POST', { dishId: 'D9999', quantity: 1 }))).status).toBe(404);
    expect(await viewCart(a.user.id, now)).toEqual(before);
  }, 30000);

  it('keeps conversation allergens and the tightest ETA, including when assessing existing items', async () => {
    await clearCart(a.user.id);
    await getDb().update(profiles).set({ allergens: [] }).where(eq(profiles.userId, a.user.id));
    try {
      const first = await setCartItem(a.user.id, { dishId: another.id, quantity: 1, extraAllergens: ['peanut'], maxEtaMinutes: 30 }, now);
      await expect(setCartItem(a.user.id, { dishId: peanut.id, quantity: 1 }, now)).rejects.toMatchObject({ reasonCode: 'ALLERGEN_CONFLICT' });
      const safeAllergen = another.allergens[0];
      expect(safeAllergen).toBeDefined();
      await expect(setCartItem(a.user.id, { dishId: safe.id, quantity: 1, extraAllergens: [safeAllergen] }, now))
        .rejects.toMatchObject({ reasonCode: 'ALLERGEN_CONFLICT' });
      const refused = await viewCart(a.user.id, now);
      expect(refused).toMatchObject({
        items: first.items, restaurant: first.restaurant, total: first.total,
        budgetCap: first.budgetCap, maxEtaMinutes: 30,
        excludedAllergens: ['peanut', safeAllergen], version: first.version + 1,
      });
      expect(refused.warnings).toContain(`${first.items[0].name}: This dish contains an allergen you need to avoid.`);
      await clearCart(a.user.id);
      await setCartItem(a.user.id, { dishId: safe.id, quantity: 1, extraAllergens: ['peanut'], maxEtaMinutes: 30 }, now);
      await setCartItem(a.user.id, { dishId: safe.id, quantity: 1, extraAllergens: ['shellfish'], maxEtaMinutes: 25 }, now);
      await setCartItem(a.user.id, { dishId: safe.id, quantity: 1, maxEtaMinutes: 45 }, now);
      const [stored] = await getDb().select().from(carts).where(eq(carts.userId, a.user.id));
      expect(stored).toMatchObject({ excludedAllergens: ['peanut', 'shellfish'], maxEtaMinutes: 25 });
    } finally {
      await clearCart(a.user.id);
      await getDb().update(profiles).set({ allergens: ['peanut'] }).where(eq(profiles.userId, a.user.id));
    }
  }, 30000);

  it('preserves items on same-restaurant replacement and carries safety limits across a switch', async () => {
    await clearCart(a.user.id);
    await setCartItem(a.user.id, { dishId: safe.id, quantity: 1, extraAllergens: ['peanut'], maxEtaMinutes: 120, maxTotal: 6000 }, now);
    expect((await viewCart(a.user.id, now)).warnings).toContain('Cart budget cap (₹6000) is above your profile default (₹5000).');
    const same = await setCartItem(a.user.id, { dishId: another.id, quantity: 2, replaceCart: true }, now);
    expect(same).toMatchObject({ budgetCap: 6000, excludedAllergens: ['peanut'], maxEtaMinutes: 120 });
    expect(same.items).toHaveLength(2);
    expect(same.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ dishId: safe.id, quantity: 1 }),
      expect.objectContaining({ dishId: another.id, quantity: 2 }),
    ]));

    const switched = await setCartItem(a.user.id, {
      dishId: secondDish.id, quantity: 1, replaceCart: true, extraAllergens: ['shellfish'], maxEtaMinutes: 180,
    }, now);
    expect(switched).toMatchObject({
      restaurant: { id: secondRestaurant.id }, budgetCap: null,
      items: [{ dishId: secondDish.id, quantity: 1 }], excludedAllergens: ['peanut', 'shellfish'], maxEtaMinutes: 120,
    });
    expect(await viewCart(a.user.id, now)).toEqual(switched);
    const empty = await setCartItem(a.user.id, { dishId: secondDish.id, quantity: 0 }, now);
    expect(empty).toMatchObject({ items: [], excludedAllergens: [], maxEtaMinutes: null, budgetCap: null });
  }, 60000);

  it('refuses an open cross-city restaurant before changing the cart', async () => {
    await clearCart(a.user.id);
    const before = await viewCart(a.user.id, now);
    const city = restaurant.city === 'Mumbai' ? 'Bengaluru' : 'Mumbai';
    await getDb().update(profiles).set({ city }).where(eq(profiles.userId, a.user.id));
    try {
      await expect(setCartItem(a.user.id, { dishId: safe.id, quantity: 1, replaceCart: true }, now))
        .rejects.toMatchObject({ reasonCode: 'CITY_MISMATCH' });
      expect(await viewCart(a.user.id, now)).toEqual(before);
    } finally {
      await getDb().update(profiles).set({ city: restaurant.city }).where(eq(profiles.userId, a.user.id));
    }
  }, 30000);

  it('accepts an open restaurant outside its usual hours and warns in the cart', async () => {
    await clearCart(a.user.id);
    const outside = new Date('2026-12-21T20:00:00Z'); // 01:30 IST, after R001's 23:00 end.
    try {
      const cart = await setCartItem(a.user.id, { dishId: safe.id, quantity: 1 }, outside);
      expect(cart).toMatchObject({ restaurant: { open: true, openHours: restaurant.open_hours }, total: safe.price });
      expect(cart.warnings).toEqual([`Outside usual hours (${restaurant.open_hours} IST)`]);
      expect(await viewCart(a.user.id, outside)).toEqual(cart);
      expect((await viewCart(a.user.id, now)).warnings).toEqual([]);
    } finally {
      await clearCart(a.user.id);
    }
  }, 30000);
});
