import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { loadEnvFile } from 'node:process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { getDb } from '@/db';
import { profiles, users } from '@/db/schema';
import { signup } from '@/services/auth';
import { createApiToken } from '@/services/tokens';
import { getRestaurantMenu, searchRestaurants } from '@/services/search';
import { GET as searchRoute } from '@/app/api/restaurants/route';
import { GET as menuRoute } from '@/app/api/restaurants/[id]/menu/route';

if (!process.env.DATABASE_URL) {
  const path = ['.env.local', '.env'].find((file) => existsSync(file));
  if (path) loadEnvFile(path);
}
const dataRoot = existsSync('data/restaurants.json') ? 'data' : 'data/twiggy_genie_v1';
type RawRestaurant = { id: string; name: string; city: string; cuisine: string; rating: number; lat: number; lng: number; is_open: boolean };
type RawDish = { id: string; restaurant_id: string; name: string; veg_type: string; allergens: string[]; price: number; prep_minutes: number; spice_level: number };
const restaurantData: RawRestaurant[] = JSON.parse(readFileSync(`${dataRoot}/restaurants.json`, 'utf8'));
const dishData: RawDish[] = JSON.parse(readFileSync(`${dataRoot}/dishes.json`, 'utf8'));
const first = restaurantData.find((row) => row.id === 'R001')!;
const email = `search-${randomUUID()}@example.com`;
const now = new Date('2026-12-21T07:00:00Z');
let account: Awaited<ReturnType<typeof signup>>;
let bearerToken = '';

function request(path: string, auth: 'session' | 'bearer' | 'none' = 'bearer') {
  return new Request(`http://localhost:3000${path}`, { headers: auth === 'session'
    ? { cookie: `twiggy_session=${account.sessionToken}` }
    : auth === 'bearer' ? { authorization: `Bearer ${bearerToken}` } : {} });
}
function menuRequest(id: string, query = '', auth: 'session' | 'bearer' | 'none' = 'bearer') {
  return menuRoute(request(`/api/restaurants/${id}/menu${query}`, auth), { params: Promise.resolve({ id }) });
}
function assertNoDescriptions(value: unknown): void {
  if (Array.isArray(value)) { value.forEach(assertNoDescriptions); return; }
  if (value && typeof value === 'object') {
    expect(Object.keys(value)).not.toContain('descriptionRaw');
    expect(Object.keys(value)).not.toContain('description');
    expect(Object.keys(value)).not.toContain('description_raw');
    Object.values(value).forEach(assertNoDescriptions);
  }
}
function assertSafeDish(dish: { id: string; vegType: string | null | undefined; allergens: string[] | null }) {
  const raw = dishData.find((row) => row.id === dish.id)!;
  expect(raw.veg_type).toBe('veg'); expect(raw.allergens).not.toContain('peanut');
  expect(dish.vegType).toBe('veg'); expect(dish.allergens).not.toContain('peanut');
}

describe('search and menu with seeded Neon data', () => {
  beforeAll(async () => {
    account = await signup(email, 'search-integration-password');
    await getDb().update(profiles).set({ city: first.city, lat: first.lat, lng: first.lng, diet: 'veg', allergens: ['peanut'], defaultBudget: 50 }).where(eq(profiles.userId, account.user.id));
    bearerToken = (await createApiToken(account.user.id, { label: 'search-test' })).token;
  }, 30000);
  afterAll(async () => {
    await getDb().delete(users).where(eq(users.email, email));
    expect(await getDb().select({ id: users.id }).from(users).where(eq(users.email, email))).toHaveLength(0);
  }, 30000);

  it('requires either a session or bearer token', async () => {
    expect((await searchRoute(request('/api/restaurants', 'none'))).status).toBe(401);
    expect((await menuRequest('R001', '', 'none')).status).toBe(401);
    for (const auth of ['session', 'bearer'] as const) {
      expect((await searchRoute(request('/api/restaurants?limit=1', auth))).status).toBe(200);
      expect((await menuRequest('R001', '', auth)).status).toBe(200);
    }
    const invalid = new Request('http://localhost:3000/api/restaurants', { headers: { authorization: 'Bearer invalid' } });
    expect((await searchRoute(invalid)).status).toBe(401);
  }, 30000);

  it('scopes city, strips descriptions recursively, and never returns unsafe dishes', async () => {
    const result = await searchRestaurants(account.user.id, { limit: 50 }, now);
    expect(result.restaurants.length).toBeGreaterThan(0); assertNoDescriptions(result);
    for (const restaurant of result.restaurants) {
      expect(restaurant.city).toBe(first.city);
      expect(restaurant.matchingDishes.length).toBeGreaterThan(0);
      restaurant.matchingDishes.forEach(assertSafeDish);
      expect(restaurant.etaMinutes).toBe(Math.min(...restaurant.matchingDishes.map((dish) => dish.etaMinutes!)));
    }
    const menu = await getRestaurantMenu(account.user.id, 'R001', {}, now);
    assertNoDescriptions(menu); menu.permittedDishes.forEach(assertSafeDish);
    expect(menu.blockedDishes.some((dish) => dish.reasonCode === 'DIET_CONFLICT')).toBe(true);
    expect(result.excludedCounts.diet).toBeGreaterThan(0);
    expect(result.excludedCounts.allergen).toBeGreaterThan(0);
    const allergenRestaurant = restaurantData.find((restaurant) => restaurant.city === first.city && dishData.some((dish) => dish.restaurant_id === restaurant.id && dish.veg_type === 'veg' && dish.allergens.includes('peanut')))!;
    const allergenMenu = await getRestaurantMenu(account.user.id, allergenRestaurant.id, {}, now);
    expect(allergenMenu.blockedDishes.some((dish) => dish.reasonCode === 'ALLERGEN_CONFLICT')).toBe(true);
  }, 30000);

  it('applies each restaurant and dish filter alone and combined', async () => {
    const base = await searchRestaurants(account.user.id, { limit: 50 }, now);
    const cuisine = await searchRestaurants(account.user.id, { cuisine: first.cuisine.toUpperCase(), limit: 50 }, now);
    expect(cuisine.restaurants.map((row) => row.id)).toEqual(base.restaurants.filter((row) => row.cuisine.toLowerCase() === first.cuisine.toLowerCase()).map((row) => row.id));
    const rated = await searchRestaurants(account.user.id, { minRating: 4.5, limit: 50 }, now);
    expect(rated.restaurants.map((row) => row.id)).toEqual(base.restaurants.filter((row) => row.rating >= 4.5).map((row) => row.id));
    const veg = await searchRestaurants(account.user.id, { veg: true, limit: 50 }, now);
    expect(veg.restaurants.map((row) => row.id)).toEqual(base.restaurants.map((row) => row.id));
    const cheap = await searchRestaurants(account.user.id, { maxPrice: 300, limit: 50 }, now);
    expect(cheap.restaurants.map((row) => row.id)).toEqual(base.restaurants.filter((row) => row.matchingDishes.some((dish) => dish.price <= 300)).map((row) => row.id));
    cheap.restaurants.forEach((row) => row.matchingDishes.forEach((dish) => expect(dish.price).toBeLessThanOrEqual(300)));
    const quick = await searchRestaurants(account.user.id, { maxEta: 20, limit: 50 }, now);
    expect(quick.restaurants.map((row) => row.id)).toEqual(base.restaurants.filter((row) => row.matchingDishes.some((dish) => dish.etaMinutes! <= 20)).map((row) => row.id));
    quick.restaurants.forEach((row) => row.matchingDishes.forEach((dish) => expect(dish.etaMinutes).toBeLessThanOrEqual(20)));
    const combined = await searchRestaurants(account.user.id, { cuisine: first.cuisine, minRating: 4, veg: true, maxPrice: 300, maxEta: 20, q: first.name.toUpperCase(), limit: 50 }, now);
    const expected = base.restaurants.filter((row) => row.cuisine === first.cuisine && row.rating >= 4 && row.name.toLowerCase().includes(first.name.toLowerCase()) && row.matchingDishes.some((dish) => dish.price <= 300 && dish.etaMinutes! <= 20));
    expect(combined.restaurants.map((row) => row.id)).toEqual(expected.map((row) => row.id));
    expect(cheap.excludedCounts.price).toBeGreaterThan(0); expect(quick.excludedCounts.eta).toBeGreaterThan(0);
  }, 60000);

  it('makes the veg filter tighten a nonveg profile without changing that profile', async () => {
    try {
      await getDb().update(profiles).set({ diet: 'nonveg' }).where(eq(profiles.userId, account.user.id));
      const unrestricted = await searchRestaurants(account.user.id, { veg: false, limit: 50 }, now);
      expect(unrestricted.restaurants.some((row) => row.matchingDishes.some((dish) => dish.vegType === 'egg' || dish.vegType === 'nonveg'))).toBe(true);
      const vegetarian = await searchRestaurants(account.user.id, { veg: true, limit: 50 }, now);
      expect(vegetarian.restaurants.length).toBeGreaterThan(0);
      vegetarian.restaurants.forEach((row) => row.matchingDishes.forEach((dish) => expect(dish.vegType).toBe('veg')));
      const [profile] = await getDb().select({ diet: profiles.diet }).from(profiles).where(eq(profiles.userId, account.user.id));
      expect(profile.diet).toBe('nonveg');
    } finally {
      await getDb().update(profiles).set({ diet: 'veg' }).where(eq(profiles.userId, account.user.id));
    }
  }, 30000);

  it('matches q against restaurant names, cuisines, and literal dish substrings', async () => {
    const base = await searchRestaurants(account.user.id, { limit: 50 }, now);
    const dish = base.restaurants.find((row) => row.id === 'R001')!.matchingDishes[0];
    for (const q of [first.name.toUpperCase(), first.cuisine.toUpperCase(), dish.name.toUpperCase()]) {
      const result = await searchRestaurants(account.user.id, { q, limit: 50 }, now);
      const expected = base.restaurants.filter((row) => row.name.toUpperCase().includes(q) || row.cuisine.toUpperCase().includes(q) || row.matchingDishes.some((item) => item.name.toUpperCase().includes(q)));
      expect(result.restaurants.map((row) => row.id)).toEqual(expected.map((row) => row.id));
      expect(result.restaurants.length).toBeGreaterThan(0);
    }
    expect((await searchRestaurants(account.user.id, { q: "%' OR 1=1 --", limit: 50 }, now)).restaurants).toEqual([]);
  }, 30000);

  it('computes same-location ETA through the domain module and tightens allergens', async () => {
    const menu = await getRestaurantMenu(account.user.id, 'R001', {}, now);
    for (const dish of menu.permittedDishes) expect(dish.etaMinutes).toBe(dishData.find((raw) => raw.id === dish.id)!.prep_minutes);
    const tightened = await getRestaurantMenu(account.user.id, 'R001', { excludeAllergens: [' MILK '] }, now);
    for (const dish of tightened.permittedDishes) { expect(dish.allergens).not.toContain('dairy'); assertSafeDish(dish); }
    const filtered = await getRestaurantMenu(account.user.id, 'R001', { maxPrice: 300, maxSpice: 2 }, now);
    expect(filtered.permittedDishes.map((row) => row.id)).toEqual(menu.permittedDishes.filter((row) => row.price <= 300 && row.spiceLevel <= 2).map((row) => row.id));
    expect(filtered.blockedDishes).toEqual(menu.blockedDishes);
    const response = await searchRoute(request('/api/restaurants?veg=true&maxPrice=300&minRating=4&maxEta=30&limit=2&excludeAllergens=milk,peanuts'));
    expect(response.status).toBe(200);
    const routeResult = await response.json(); assertNoDescriptions(routeResult);
    for (const restaurant of routeResult.restaurants) {
      expect(restaurant.rating).toBeGreaterThanOrEqual(4);
      for (const dish of restaurant.matchingDishes) {
        assertSafeDish(dish); expect(dish.price).toBeLessThanOrEqual(300);
        expect(dish.etaMinutes).toBeLessThanOrEqual(30); expect(dish.allergens).not.toContain('dairy');
      }
    }
    const tightenedSearch = await searchRestaurants(account.user.id, { excludeAllergens: ['milk'], limit: 50 }, now);
    tightenedSearch.restaurants.forEach((row) => row.matchingDishes.forEach((dish) => { assertSafeDish(dish); expect(dish.allergens).not.toContain('dairy'); }));
  }, 30000);

  it('shows closed restaurants without claiming they accept orders', async () => {
    const closed = restaurantData.find((row) => row.city === first.city && !row.is_open)!;
    expect(closed).toBeTruthy();
    const menu = await getRestaurantMenu(account.user.id, closed.id, {}, now);
    expect(menu.restaurant.open).toBe(false); expect(menu.permittedDishes.length).toBeGreaterThan(0);
    const search = await searchRestaurants(account.user.id, { q: closed.name, limit: 50 }, now);
    expect(search.restaurants.find((row) => row.id === closed.id)?.open).toBe(false);
  }, 30000);

  it('filters spice levels and ranks open restaurants before closed ones', async () => {
    const { restaurants } = await searchRestaurants(account.user.id, { minSpice: 4, limit: 50 }, now);
    expect(restaurants.some((row) => row.open)).toBe(true);
    expect(restaurants.some((row) => !row.open)).toBe(true);
    const rank = (eta: number | null) => eta ?? Infinity;
    const sorted = [...restaurants].sort((a, b) =>
      Number(b.open) - Number(a.open) || b.rating - a.rating ||
      rank(a.etaMinutes) - rank(b.etaMinutes) || a.id.localeCompare(b.id));
    expect(restaurants).toEqual(sorted);
    for (const row of restaurants) {
      expect(row.matchingDishes.every((dish) => dish.spiceLevel >= 4)).toBe(true);
      expect(row.matchingDishes).toEqual([...row.matchingDishes].sort((a, b) =>
        b.spiceLevel - a.spiceLevel || b.rating - a.rating || a.price - b.price || a.id.localeCompare(b.id)));
    }
    const response = await searchRoute(request('/api/restaurants?minSpice=4&maxSpice=4'));
    expect(response.status).toBe(200);
    const body: typeof restaurants = (await response.json()).restaurants;
    expect(body.length).toBeGreaterThan(0);
    expect(body.flatMap((row) => row.matchingDishes).every((dish) => dish.spiceLevel === 4)).toBe(true);
  }, 30000);

  it('recognizes spicy as a preference and sorts ordinary dish matches by rating and price', async () => {
    const base = await searchRestaurants(account.user.id, { limit: 50 }, now);
    for (const row of base.restaurants) {
      expect(row.matchingDishes).toEqual([...row.matchingDishes].sort((a, b) =>
        b.rating - a.rating || a.price - b.price || a.id.localeCompare(b.id)));
    }
    const spicy = await searchRestaurants(account.user.id, { q: 'Spicy', limit: 50 }, now);
    expect(spicy.restaurants.length).toBeGreaterThan(0);
    expect(spicy.restaurants.flatMap((row) => row.matchingDishes).every((dish) => dish.spiceLevel >= 4)).toBe(true);
    const qualified = await searchRestaurants(account.user.id, { q: `spicy ${first.name}`, limit: 50 }, now);
    expect(qualified.restaurants.some((row) => row.id === first.id)).toBe(true);
  }, 30000);

  it('paginates qualified restaurants without duplicates or omissions', async () => {
    const all = await searchRestaurants(account.user.id, { limit: 50, maxPrice: 300 }, now);
    const firstPage = await searchRestaurants(account.user.id, { limit: 2, maxPrice: 300 }, now);
    expect(firstPage.restaurants.map((row) => row.id)).toEqual(all.restaurants.slice(0, 2).map((row) => row.id));
    expect(firstPage.nextCursor).toBe(firstPage.restaurants[1].id);
    const secondPage = await searchRestaurants(account.user.id, { limit: 50, maxPrice: 300, cursor: firstPage.nextCursor! }, now);
    expect([...firstPage.restaurants, ...secondPage.restaurants].map((row) => row.id)).toEqual(all.restaurants.map((row) => row.id));
    expect(secondPage.nextCursor).toBeNull();
  }, 30000);

  it('rejects invalid filters, returns 404 for unknown restaurants, and handles missing location honestly', async () => {
    for (const query of ['veg=no', 'limit=51', 'limit=0', 'maxPrice=-1', 'maxPrice=1.5', 'maxEta=NaN', 'minRating=6',
      'maxPrice=', 'limit=2&limit=3', 'minSpice=0', 'maxSpice=6', 'maxSpice=1.5', 'minSpice=4&maxSpice=2']) {
      expect((await searchRoute(request(`/api/restaurants?${query}`))).status).toBe(400);
    }
    expect((await menuRequest('R001', '?maxSpice=6')).status).toBe(400);
    expect((await menuRequest('R999')).status).toBe(404);
    await getDb().update(profiles).set({ lat: null, lng: null }).where(eq(profiles.userId, account.user.id));
    const fallback = await getRestaurantMenu(account.user.id, 'R001', {}, now);
    expect(fallback.permittedDishes.every((row) => row.etaMinutes !== null)).toBe(true);
    await getDb().update(profiles).set({ city: null, lat: null, lng: null }).where(eq(profiles.userId, account.user.id));
    const menu = await getRestaurantMenu(account.user.id, 'R001', {}, now);
    expect(menu.permittedDishes.every((row) => row.etaMinutes === null)).toBe(true);
    expect((await searchRestaurants(account.user.id, { maxEta: 20 }, now)).restaurants).toEqual([]);
  }, 60000);
});
