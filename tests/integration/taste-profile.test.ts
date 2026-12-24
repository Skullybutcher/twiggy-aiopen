import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { getDb } from '@/db';
import { carts, confirmations, dishes, orders, profiles, restaurants, users, userTasteProfiles } from '@/db/schema';
import { signup } from '@/services/auth';
import { setCartItem } from '@/services/cart';
import { cancelOrder, placeOrder, previewOrder } from '@/services/orders';
import { getPersonalizedRecommendations } from '@/services/taste-profile';

const suffix = randomUUID();
const email = `taste-${suffix}@example.com`;
const restaurantId = `taste-restaurant-${suffix}`;
const dishId = `taste-dish-${suffix}`;
const now = new Date('2026-12-21T07:00:00Z');
const profile = { city: 'Bengaluru', lat: 12.9716, lng: 77.5946, diet: 'veg', allergens: [] as string[], defaultBudget: 500 };
let userId: string;
const db = getDb();

async function place(at: Date) {
  await setCartItem(userId, { dishId, quantity: 1 }, at);
  const preview = await previewOrder(userId, { address: 'Test address' }, at);
  const input = { confirmationId: preview.confirmationId };
  return { input, order: await placeOrder(userId, input, at) };
}

describe('hidden taste memory and read-only recommendations', () => {
  beforeAll(async () => {
    userId = (await signup(email, 'test-taste-password')).user.id;
    await db.batch([
      db.update(profiles).set(profile).where(eq(profiles.userId, userId)),
      db.insert(restaurants).values({
        id: restaurantId, name: 'Test Taste Kitchen', city: profile.city, cuisine: 'South Indian', rating: 4.5,
        lat: profile.lat, lng: profile.lng, openHours: '10:00-23:00', isOpen: true, priceBand: 2, descriptionRaw: 'Never expose this fixture.',
      }),
      db.insert(dishes).values({
        id: dishId, restaurantId, name: 'Test Peanut Rice', price: 275, vegType: 'veg', jainFriendly: false,
        spiceLevel: 2, allergens: ['peanut'], prepMinutes: 12, rating: 4.5,
      }),
    ]);
  }, 30000);

  afterAll(async () => {
    if (!userId) return;
    await db.batch([
      db.delete(confirmations).where(eq(confirmations.userId, userId)),
      db.delete(orders).where(eq(orders.userId, userId)),
      db.delete(carts).where(eq(carts.userId, userId)),
      db.delete(users).where(eq(users.id, userId)),
      db.delete(restaurants).where(eq(restaurants.id, restaurantId)),
    ]);
  }, 30000);

  it('counts committed placements once, removes cancellations, and applies each current safety rule', async () => {
    expect(await getPersonalizedRecommendations(userId)).toEqual({ coldStart: true, recommendations: [] });
    expect(await db.$count(userTasteProfiles, eq(userTasteProfiles.userId, userId))).toBe(0);
    const first = await place(now);
    await expect(placeOrder(userId, first.input, now)).resolves.toMatchObject({ orderId: first.order.orderId, idempotent: true });
    const later = new Date(now.getTime() + 1000);
    const second = await place(later);
    const [taste] = await db.select().from(userTasteProfiles).where(eq(userTasteProfiles.userId, userId));
    expect(taste).toMatchObject({ basedOnOrders: 2, summary: {
      topDishes: [{ dishId, restaurantId, count: 2, lastOrderedAt: expect.any(String) }],
      topRestaurants: [{ restaurantId, count: 2 }], topCuisines: [{ cuisine: 'South Indian', count: 2 }], avgItemPrice: 275,
    } });
    expect(new Date(taste.summary.topDishes[0].lastOrderedAt)).toEqual(later);
    expect(await getPersonalizedRecommendations(userId, { limit: 3 })).toMatchObject({
      coldStart: false, recommendations: [{ dishId, open: true, memoryReason: 'Because you ordered Test Peanut Rice 2×' }],
    });
    await cancelOrder(userId, second.order.orderId, later);
    expect(await getPersonalizedRecommendations(userId)).toMatchObject({ recommendations: [{ memoryReason: 'Because you ordered Test Peanut Rice 1×' }] });

    for (const restriction of [{ allergens: ['groundnut'] }, { diet: 'jain' }, { city: 'Delhi' }, { defaultBudget: 250 }]) {
      await db.update(profiles).set({ ...profile, ...restriction }).where(eq(profiles.userId, userId));
      expect(await getPersonalizedRecommendations(userId)).toEqual({ coldStart: false, recommendations: [] });
    }
    await db.update(profiles).set(profile).where(eq(profiles.userId, userId));
    await db.update(restaurants).set({ isOpen: false }).where(eq(restaurants.id, restaurantId));
    expect(await getPersonalizedRecommendations(userId)).toEqual({ coldStart: false, recommendations: [] });
  }, 60000);
});
