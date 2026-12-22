import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { loadEnvFile } from 'node:process';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { getDb } from '@/db';
import { confirmations, carts, dishes, orders, profiles, restaurants, users, orderItems, orderEvents } from '@/db/schema';
import { signup } from '@/services/auth';
import { clearCart, setCartItem, viewCart } from '@/services/cart';
import { createApiToken } from '@/services/tokens';
import { hashOrderSnapshot, placeOrder, previewOrder } from '@/services/orders';
import { POST as previewRoute } from '@/app/api/orders/preview/route';
import { POST as placeRoute } from '@/app/api/orders/route';

if (!process.env.DATABASE_URL) { const path = ['.env.local', '.env'].find(existsSync); if (path) loadEnvFile(path); }
const now = new Date('2026-12-21T07:00:00Z');
const emails = [`confirm-${randomUUID()}@example.com`, `confirm-${randomUUID()}@example.com`];
let a: Awaited<ReturnType<typeof signup>>, b: Awaited<ReturnType<typeof signup>>;
let limitedToken = '';
function request(path: string, body: unknown, auth: 'session' | 'limited' | 'none' = 'session') {
  return new Request(`http://localhost:3000/api/orders${path}`, { method: 'POST', headers: {
    'content-type': 'application/json', ...(auth === 'session' ? { cookie: `twiggy_session=${a.sessionToken}` } : auth === 'limited' ? { authorization: `Bearer ${limitedToken}` } : {}),
  }, body: JSON.stringify(body) });
}
async function prepare(quantity = 1) {
  await clearCart(a.user.id);
  await getDb().update(profiles).set({ diet: 'veg', allergens: [], address: 'Profile address', city: 'Bengaluru', lat: 13.04221, lng: 77.61355, defaultBudget: 5000 }).where(eq(profiles.userId, a.user.id));
  return setCartItem(a.user.id, { dishId: 'D0003', quantity, maxTotal: 5000 }, now);
}

describe('confirmation protocol with Neon', () => {
  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(now);
    a = await signup(emails[0], 'confirmation-test-password'); b = await signup(emails[1], 'confirmation-test-password');
    limitedToken = (await createApiToken(a.user.id, { label: 'limited', spendLimit: 100 })).token;
  }, 30000);
  afterAll(async () => {
    try {
      const ids = (await getDb().select({ id: users.id }).from(users).where(inArray(users.email, emails))).map((row) => row.id);
      if (ids.length) {
        await getDb().delete(confirmations).where(inArray(confirmations.userId, ids));
        await getDb().delete(orders).where(inArray(orders.userId, ids));
        await getDb().delete(carts).where(inArray(carts.userId, ids));
        await getDb().delete(users).where(inArray(users.id, ids));
        expect(await getDb().select().from(users).where(inArray(users.id, ids))).toHaveLength(0);
      }
    } finally { vi.useRealTimers(); }
  }, 30000);

  it('hashes canonical snapshots deterministically without mutating input', () => {
    const profile = { diet: 'veg', allergens: ['soy', 'egg'], lat: 13.04221, lng: 77.61355, defaultBudget: 600, city: 'Bengaluru', address: null };
    const snapshot = { userId: 'u', restaurantId: 'R001', cartVersion: 1, address: 'Address', budgetCap: 500, total: 300, profile,
      excludedAllergens: ['soy', 'dairy'], maxEtaMinutes: 30,
      items: [{ dishId: 'D0002', quantity: 1, unitPrice: 200 }, { dishId: 'D0001', quantity: 1, unitPrice: 100 }] };
    const before = structuredClone(snapshot);
    expect(hashOrderSnapshot(snapshot)).toBe(hashOrderSnapshot({
      ...snapshot, items: [...snapshot.items].reverse(), excludedAllergens: [...snapshot.excludedAllergens].reverse(),
      profile: { ...profile, allergens: [...profile.allergens].reverse() },
    }));
    expect(hashOrderSnapshot(snapshot)).toMatch(/^[a-f0-9]{64}$/);
    for (const changed of [{ ...snapshot, address: 'Other' }, { ...snapshot, cartVersion: 2 }, { ...snapshot, total: 301 },
      { ...snapshot, maxEtaMinutes: 29 }, { ...snapshot, excludedAllergens: ['soy'] },
      { ...snapshot, profile: { ...profile, defaultBudget: 700 } },
    ]) expect(hashOrderSnapshot(changed)).not.toBe(hashOrderSnapshot(snapshot));
    expect(snapshot).toEqual(before);
  });
  it('requires authentication and rejects empty carts without confirmations', async () => {
    expect((await previewRoute(request('/preview', {}, 'none'))).status).toBe(401);
    expect((await placeRoute(request('', {}, 'none'))).status).toBe(401);
    const response = await previewRoute(request('/preview', {})); expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { reasonCode: 'EMPTY_CART' } });
    expect(await getDb().select().from(confirmations).where(eq(confirmations.userId, a.user.id))).toHaveLength(0);
  }, 30000);
  it('supports a body-less preview and reports a missing confirmation on body-less placement', async () => {
    await prepare();
    const headers = { cookie: `twiggy_session=${a.sessionToken}` };
    const preview = await previewRoute(new Request('http://localhost:3000/api/orders/preview', { method: 'POST', headers }));
    expect(preview.status).toBe(201);
    const placed = await placeRoute(new Request('http://localhost:3000/api/orders', { method: 'POST', headers }));
    expect(placed.status).toBe(400); expect(await placed.json()).toMatchObject({ error: { reasonCode: 'CONFIRMATION_INVALID' } });
  }, 30000);
  it('places the exact approved address, snapshots items, clears cart, and retries idempotently', async () => {
    const cart = await prepare();
    const response = await previewRoute(request('/preview', { address: '  Approved override  ', maxEtaMinutes: 30 }));
    expect(response.status).toBe(201); const preview = await response.json();
    expect(preview.address).toBe('Approved override'); expect(preview.requiresHighValueAck).toBe(false);
    expect(preview.safetyReceipt).toMatchObject({ dietChecked: 'veg', allergensChecked: [], budgetCap: 5000, total: 343, restaurantOpen: true });
    expect(new Date(preview.expiresAt).getTime() - now.getTime()).toBe(600000);
    expect(JSON.stringify(preview)).not.toMatch(/descriptionRaw|description_raw|snapshotHash/);
    const placed = await placeRoute(request('', { confirmationId: preview.confirmationId }));
    expect(placed.status).toBe(201); const body = await placed.json();
    expect(body).toMatchObject({ status: 'PLACED', total: 343, address: 'Approved override', promisedEta: 10 });
    expect(await viewCart(a.user.id, now)).toMatchObject({ items: [], version: cart.version + 1, restaurant: null, budgetCap: null });
    expect(await getDb().select().from(orderItems).where(eq(orderItems.orderId, body.orderId))).toHaveLength(1);
    expect(await getDb().select().from(orderEvents).where(eq(orderEvents.orderId, body.orderId))).toHaveLength(1);
    const retry = await placeRoute(request('', { confirmationId: preview.confirmationId }));
    expect(retry.status).toBe(200); expect((await retry.json()).orderId).toBe(body.orderId);
    const later = await placeOrder(a.user.id, { confirmationId: preview.confirmationId }, new Date(now.getTime() + 700000));
    expect(later.orderId).toBe(body.orderId);
  }, 60000);
  it('rejects missing, malformed, forged, and other-user confirmation IDs', async () => {
    for (const confirmationId of [undefined, 'bad', randomUUID()]) {
      const response = await placeRoute(request('', { confirmationId })); expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: { reasonCode: 'CONFIRMATION_INVALID' } });
    }
    await prepare(); const preview = await previewOrder(a.user.id, {}, now);
    await expect(placeOrder(b.user.id, { confirmationId: preview.confirmationId }, now)).rejects.toMatchObject({ reasonCode: 'CONFIRMATION_INVALID' });
  }, 30000);
  it('rejects expired, cart-edited, and forged snapshot previews', async () => {
    await prepare(); let preview = await previewOrder(a.user.id, {}, now);
    await expect(placeOrder(a.user.id, { confirmationId: preview.confirmationId }, new Date(now.getTime() + 600000))).rejects.toMatchObject({ reasonCode: 'CONFIRMATION_EXPIRED' });
    await setCartItem(a.user.id, { dishId: 'D0003', quantity: 2 }, now);
    await expect(placeOrder(a.user.id, { confirmationId: preview.confirmationId }, now)).rejects.toMatchObject({ reasonCode: 'CONFIRMATION_STALE' });
    preview = await previewOrder(a.user.id, {}, now);
    // Change stored total rather than shared catalog rows: simulate a stale/forged snapshot without disrupting other suites.
    await getDb().update(confirmations).set({ snapshotHash: '0'.repeat(64) }).where(eq(confirmations.id, preview.confirmationId));
    await expect(placeOrder(a.user.id, { confirmationId: preview.confirmationId }, now)).rejects.toMatchObject({ reasonCode: 'CONFIRMATION_STALE' });
  }, 30000);
  it('detects a changed price using a disposable catalog fixture', async () => {
    const dishId = `confirmation-${randomUUID()}`;
    await getDb().insert(dishes).values({ id: dishId, restaurantId: 'R001', name: 'Price test fixture', price: 343, vegType: 'veg', jainFriendly: true, spiceLevel: 1, allergens: [], prepMinutes: 10, rating: 4 });
    try {
      await prepare(); await clearCart(a.user.id);
      await setCartItem(a.user.id, { dishId, quantity: 1, maxTotal: 5000 }, now);
      const preview = await previewOrder(a.user.id, {}, now);
      await getDb().update(dishes).set({ price: 344 }).where(eq(dishes.id, dishId));
      await expect(placeOrder(a.user.id, { confirmationId: preview.confirmationId }, now)).rejects.toMatchObject({ reasonCode: 'CONFIRMATION_STALE' });
    } finally { await clearCart(a.user.id); await getDb().delete(dishes).where(eq(dishes.id, dishId)); }
  }, 60000);
  it('requires a separate high-value acknowledgement and retains the unused confirmation on refusal', async () => {
    await prepare(7); const preview = await previewOrder(a.user.id, {}, now); expect(preview.requiresHighValueAck).toBe(true);
    await expect(placeOrder(a.user.id, { confirmationId: preview.confirmationId }, now)).rejects.toMatchObject({ reasonCode: 'HIGH_VALUE_CONFIRM_REQUIRED' });
    const [unused] = await getDb().select().from(confirmations).where(eq(confirmations.id, preview.confirmationId)); expect(unused.usedAt).toBeNull();
    expect((await placeOrder(a.user.id, { confirmationId: preview.confirmationId, highValueAck: true }, now)).total).toBe(2401);
  }, 30000);
  it.each([
    { defaultBudget: 4500 }, { diet: 'jain' }, { allergens: ['wheat'] }, { city: 'Mumbai' },
    { lat: 13.2 }, { lng: 77.9 },
  ])('stales the confirmation without consuming it when the profile changes: %j', async (change) => {
    await prepare();
    const preview = await previewOrder(a.user.id, {}, now);
    await getDb().update(profiles).set(change).where(eq(profiles.userId, a.user.id));
    await expect(placeOrder(a.user.id, { confirmationId: preview.confirmationId }, now)).rejects.toMatchObject({ reasonCode: 'CONFIRMATION_STALE' });
    const [row] = await getDb().select().from(confirmations).where(eq(confirmations.id, preview.confirmationId)); expect(row.usedAt).toBeNull();
  }, 30000);
  it('enforces saved cart allergens, ETA and restaurant city at both checkout stages', async () => {
    await prepare();
    const db = getDb();
    const id = `checkout-${randomUUID()}`;
    const [source] = await db.select().from(restaurants).where(eq(restaurants.id, 'R001'));
    const [dish] = await db.select().from(dishes).where(eq(dishes.id, 'D0003'));
    await db.batch([
      db.insert(restaurants).values({ ...source, id }),
      db.insert(dishes).values({ ...dish, id, restaurantId: id }),
    ]);
    try {
      await setCartItem(a.user.id, { dishId: id, quantity: 1, replaceCart: true, extraAllergens: ['peanut'], maxEtaMinutes: 30, maxTotal: 6000 }, now);
      const preview = await previewOrder(a.user.id, { maxEtaMinutes: 60 }, now);
      expect(preview.safetyReceipt).toMatchObject({
        allergensChecked: expect.arrayContaining(['peanut']),
        warnings: ['Cart budget cap (₹6000) is above your profile default (₹5000).'],
      });
      const attempts = () => [
        previewOrder(a.user.id, { maxEtaMinutes: 60 }, now),
        placeOrder(a.user.id, { confirmationId: preview.confirmationId }, now),
      ];
      await db.update(dishes).set({ prepMinutes: 31 }).where(eq(dishes.id, id));
      await Promise.all(attempts().map((attempt) => expect(attempt).rejects.toMatchObject({ reasonCode: 'ETA_EXCEEDED' })));
      await db.update(dishes).set({ prepMinutes: dish.prepMinutes, allergens: ['groundnut'] }).where(eq(dishes.id, id));
      await Promise.all(attempts().map((attempt) => expect(attempt).rejects.toMatchObject({ reasonCode: 'ALLERGEN_CONFLICT' })));
      await db.update(dishes).set({ allergens: dish.allergens }).where(eq(dishes.id, id));
      await db.update(restaurants).set({ city: 'Mumbai' }).where(eq(restaurants.id, id));
      await Promise.all(attempts().map((attempt) => expect(attempt).rejects.toMatchObject({ reasonCode: 'CITY_MISMATCH' })));
      const [unconsumed] = await db.select().from(confirmations).where(eq(confirmations.id, preview.confirmationId));
      expect(unconsumed.usedAt).toBeNull();
      await db.update(restaurants).set({ city: source.city, isOpen: false }).where(eq(restaurants.id, id));
      await Promise.all(attempts().map((attempt) => expect(attempt).rejects.toMatchObject({ reasonCode: 'RESTAURANT_CLOSED' })));
      await db.update(restaurants).set({ isOpen: true }).where(eq(restaurants.id, id));
      await expect(placeOrder(a.user.id, { confirmationId: preview.confirmationId }, now)).resolves.toMatchObject({ status: 'PLACED' });
      expect(await viewCart(a.user.id, now)).toMatchObject({
        items: [], excludedAllergens: [], maxEtaMinutes: null, budgetCap: null,
      });
    } finally {
      await clearCart(a.user.id);
      await db.delete(orders).where(eq(orders.restaurantId, id));
      await db.delete(restaurants).where(eq(restaurants.id, id));
    }
  }, 60000);
  it('warns outside usual hours, permits placement across the boundary, and still enforces ETA', async () => {
    await prepare();
    const before = await getDb().select().from(confirmations).where(eq(confirmations.userId, a.user.id));
    await expect(previewOrder(a.user.id, { maxEtaMinutes: 1 }, now)).rejects.toMatchObject({ reasonCode: 'ETA_EXCEEDED' });
    expect(await getDb().select().from(confirmations).where(eq(confirmations.userId, a.user.id))).toHaveLength(before.length);
    const lastMinute = new Date('2026-12-21T17:29:00Z');
    const outside = new Date('2026-12-21T17:30:00Z');
    const preview = await previewOrder(a.user.id, {}, lastMinute);
    expect(preview.safetyReceipt.warnings).toEqual([]);
    const latePreview = await previewOrder(a.user.id, {}, outside);
    expect(latePreview.safetyReceipt).toMatchObject({
      restaurantOpen: true, warnings: ['Outside usual hours (10:00-23:00 IST)'],
    });
    await expect(placeOrder(a.user.id, { confirmationId: preview.confirmationId }, outside))
      .resolves.toMatchObject({ status: 'PLACED' });
  }, 30000);
  it('enforces the authenticated token spend limit and session origin checks', async () => {
    await prepare(); const preview = await previewOrder(a.user.id, {}, now);
    const limited = await placeRoute(request('', { confirmationId: preview.confirmationId }, 'limited'));
    expect(limited.status).toBe(422); expect(await limited.json()).toMatchObject({ error: { reasonCode: 'SPEND_LIMIT_EXCEEDED' } });
    expect((await placeRoute(request('', { confirmationId: preview.confirmationId, tokenSpendLimit: 99999 }, 'limited'))).status).toBe(400);
    const crossOrigin = request('/preview', {}); crossOrigin.headers.set('origin', 'https://external.example');
    expect((await previewRoute(crossOrigin)).status).toBe(403);
  }, 30000);
  it('rejects over-budget previews without consuming existing confirmations', async () => {
    await prepare(); await setCartItem(a.user.id, { dishId: 'D0001', quantity: 1 }, now);
    const preview = await previewOrder(a.user.id, {}, now);
    const [cart] = await getDb().select().from(carts).where(eq(carts.userId, a.user.id));
    await getDb().update(carts).set({ budgetCap: 100 }).where(eq(carts.id, cart.id));
    await expect(previewOrder(a.user.id, {}, now)).rejects.toMatchObject({ reasonCode: 'BUDGET_EXCEEDED' });
    expect((await getDb().select().from(confirmations).where(eq(confirmations.id, preview.confirmationId)))[0].usedAt).toBeNull();
  }, 30000);
  it('treats legacy confirmations without an approved address as stale', async () => {
    await prepare(); const preview = await previewOrder(a.user.id, {}, now);
    await getDb().update(confirmations).set({ address: null }).where(eq(confirmations.id, preview.confirmationId));
    await expect(placeOrder(a.user.id, { confirmationId: preview.confirmationId }, now)).rejects.toMatchObject({ reasonCode: 'CONFIRMATION_STALE' });
  }, 30000);
  it('allows only one of two concurrent confirmations for the same cart to place', async () => {
    await prepare(); const one = await previewOrder(a.user.id, {}, now); const two = await previewOrder(a.user.id, {}, now);
    const before = (await getDb().select().from(orders).where(eq(orders.userId, a.user.id))).length;
    const results = await Promise.allSettled([placeOrder(a.user.id, { confirmationId: one.confirmationId }, now), placeOrder(a.user.id, { confirmationId: two.confirmationId }, now)]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const failure = results.find((result) => result.status === 'rejected');
    expect(failure?.status === 'rejected' && failure.reason.reasonCode).toBe('CONFIRMATION_STALE');
    expect(await getDb().select().from(orders).where(eq(orders.userId, a.user.id))).toHaveLength(before + 1);
  }, 60000);
  it('creates exactly one order under concurrent placement and stales competing previews', async () => {
    await prepare(); const preview = await previewOrder(a.user.id, {}, now); const competing = await previewOrder(a.user.id, {}, now);
    const beforeCount = (await getDb().select({ id: orders.id }).from(orders).where(eq(orders.userId, a.user.id))).length;
    const results = await Promise.all([placeOrder(a.user.id, { confirmationId: preview.confirmationId }, now), placeOrder(a.user.id, { confirmationId: preview.confirmationId }, now)]);
    expect(results[0].orderId).toBe(results[1].orderId);
    expect(await getDb().select({ id: orders.id }).from(orders).where(eq(orders.userId, a.user.id))).toHaveLength(beforeCount + 1);
    expect(results.filter((result) => !result.idempotent)).toHaveLength(1);
    expect(await getDb().select().from(orderItems).where(eq(orderItems.orderId, results[0].orderId))).toHaveLength(1);
    await expect(placeOrder(a.user.id, { confirmationId: competing.confirmationId }, now)).rejects.toMatchObject({ reasonCode: 'CONFIRMATION_STALE' });
  }, 60000);
});
