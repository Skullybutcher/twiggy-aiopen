import { and, asc, eq, getTableColumns, inArray, sql } from 'drizzle-orm';
import { unstable_cache } from 'next/cache';
import { z, ZodError } from 'zod';
import { getDb } from '@/db';
import { dishes, restaurants } from '@/db/schema';
import { checkDishGuardrails, normalizeAllergens, sanitizeCatalogText } from '@/domain/guardrails';
import type { GuardrailReasonCode } from '@/domain/guardrails';
import { calculateEtaMinutes } from '@/domain/eta';
import { isRestaurantOpen } from '@/domain/hours';
import type { DishCandidate, DishCard } from '@/lib/dish-card';
import { getSessionUser } from '@/services/auth';
import { cityCentres, cityInput, dietInput, getProfile, ProfileNotFoundError } from '@/services/profile';
import { authenticateBearerToken } from '@/services/tokens';

const positiveInteger = z.number().int().positive();
const searchSpice = z.number().int().min(1).max(5).optional();
const extraAllergens = z.array(z.string().trim().min(1)).transform(normalizeAllergens).optional();
export const searchFilters = z.strictObject({
  q: z.string().trim().min(1).max(120).optional(),
  cuisine: z.string().trim().min(1).max(120).optional(),
  veg: z.boolean().optional(),
  maxPrice: positiveInteger.optional(),
  minRating: z.number().min(0).max(5).optional(),
  maxEta: positiveInteger.optional(),
  minSpice: searchSpice,
  maxSpice: searchSpice,
  excludeAllergens: extraAllergens,
  limit: z.number().int().min(1).max(50).default(20),
  cursor: z.string().regex(/^R\d{3}$/).optional(),
}).refine(({ minSpice, maxSpice }) => minSpice === undefined || maxSpice === undefined || minSpice <= maxSpice, {
  path: ['maxSpice'], message: 'Maximum spice must be at least the minimum',
});
export const menuFilters = z.strictObject({
  maxPrice: positiveInteger.optional(),
  maxSpice: z.number().int().min(0).max(5).optional(),
  excludeAllergens: extraAllergens,
});
const catalogDiet = z.enum(['veg', 'egg', 'nonveg']);
const { descriptionRaw: _descriptionRaw, ...publicRestaurant } = getTableColumns(restaurants);
type Restaurant = Omit<typeof restaurants.$inferSelect, 'descriptionRaw'>;
type Dish = typeof dishes.$inferSelect;
type Profile = Awaited<ReturnType<typeof getProfile>>;
type ExcludedCounts = { diet: number; allergen: number; price: number; eta: number; unverified: number };
const emptyCounts = (): ExcludedCounts => ({ diet: 0, allergen: 0, price: 0, eta: 0, unverified: 0 });

export class RestaurantNotFoundError extends Error {
  constructor() { super('Restaurant not found'); }
}
class CatalogQueryError extends Error {}

/** Either valid credential works; an explicit valid bearer takes precedence. */
export async function getSearchUserId(request: Request): Promise<string | null> {
  const bearer = await authenticateBearerToken(request);
  if (bearer) return bearer.userId;
  return (await getSessionUser(request))?.userId ?? null;
}

function parseQuery(params: URLSearchParams, allowed: readonly string[]): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const key of new Set(params.keys())) {
    if (!allowed.includes(key)) throw new CatalogQueryError();
    const values = params.getAll(key);
    if (key === 'excludeAllergens') {
      result[key] = values.flatMap((value) => value.split(',')).map((value) => value.trim()).filter(Boolean);
    } else {
      if (values.length !== 1) throw new CatalogQueryError();
      const value = values[0];
      if (key === 'veg') {
        if (value !== 'true' && value !== 'false') throw new CatalogQueryError();
        result[key] = value === 'true';
      } else if (['maxPrice', 'minRating', 'maxEta', 'limit', 'minSpice', 'maxSpice'].includes(key)) {
        result[key] = value.trim() === '' ? NaN : Number(value);
      } else result[key] = value;
    }
  }
  return result;
}
export function parseSearchQuery(params: URLSearchParams) {
  return searchFilters.parse(parseQuery(params, Object.keys(searchFilters.shape)));
}
export function parseMenuQuery(params: URLSearchParams) {
  return menuFilters.parse(parseQuery(params, Object.keys(menuFilters.shape)));
}
export function catalogErrorResponse(error: unknown): Response {
  if (error instanceof ZodError || error instanceof CatalogQueryError) {
    return Response.json({ error: 'Invalid query parameters' }, { status: 400 });
  }
  if (error instanceof RestaurantNotFoundError || error instanceof ProfileNotFoundError) {
    return Response.json({ error: error.message }, { status: 404 });
  }
  // Raw DB errors can contain query parameters; never log or return them.
  return Response.json({ error: 'Catalog unavailable' }, { status: 500 });
}

function restaurantOutput(safe: Restaurant, now: Date) {
  return {
    id: safe.id, name: sanitizeCatalogText(safe.name), city: sanitizeCatalogText(safe.city),
    cuisine: sanitizeCatalogText(safe.cuisine), rating: safe.rating,
    open: isRestaurantOpen(safe.isOpen, safe.openHours, now),
    openHours: safe.openHours, priceBand: safe.priceBand,
  };
}
function userLocation(profile: Profile) {
  if (profile.lat !== null && profile.lng !== null) return { lat: profile.lat, lng: profile.lng };
  const city = cityInput.safeParse(profile.city);
  return city.success ? cityCentres[city.data] : null;
}
function evaluateDish(row: Dish, restaurant: Restaurant, profile: Profile, excludeAllergens: string[] = [],
  checkout?: { maxEtaMinutes?: number | null; maxPrice?: number }) {
  const parsedDiet = catalogDiet.safeParse(row.vegType);
  const vegType = parsedDiet.success ? parsedDiet.data : null;
  const location = userLocation(profile);
  const etaMinutes = location ? calculateEtaMinutes({
    prepMinutes: row.prepMinutes, from: { lat: restaurant.lat, lng: restaurant.lng }, to: location,
  }).etaMinutes : null;
  const decision = checkDishGuardrails({
    user: { diet: dietInput.parse(profile.diet), allergens: profile.allergens, defaultBudget: profile.defaultBudget },
    userCity: checkout ? profile.city : null, restaurantCity: restaurant.city,
    constraints: { extraAllergens: excludeAllergens, maxEtaMinutes: checkout?.maxEtaMinutes,
      budgetCap: checkout ? Math.min(profile.defaultBudget, checkout.maxPrice ?? Infinity) : Number.MAX_SAFE_INTEGER },
    cart: { restaurantId: null, currentTotal: 0 },
    dish: { id: row.id, restaurantId: row.restaurantId, price: row.price, vegType, jainFriendly: row.jainFriendly, allergens: row.allergens },
    quantity: 1, restaurantOpen: checkout ? isRestaurantOpen(restaurant.isOpen) : true, etaMinutes,
  });
  return {
    decision,
    dish: {
      id: row.id, restaurantId: row.restaurantId, name: sanitizeCatalogText(row.name),
      price: row.price, vegType, jainFriendly: row.jainFriendly, spiceLevel: row.spiceLevel,
      allergens: row.allergens == null ? null : normalizeAllergens(row.allergens),
      prepMinutes: row.prepMinutes, rating: row.rating, etaMinutes,
    },
  };
}

export async function verifyDishCards(userId: string, candidates: (Omit<DishCandidate, 'price'> & { price?: number })[],
  constraints: { excludedAllergens?: string[]; maxEtaMinutes?: number | null; maxPrice?: number } = {}, limit = 5): Promise<DishCard[]> {
  if (!candidates.length) return [];
  const [profile, rows] = await Promise.all([
    getProfile(userId),
    getDb().select({ dish: dishes, restaurant: publicRestaurant }).from(dishes)
      .innerJoin(restaurants, eq(dishes.restaurantId, restaurants.id))
      .where(inArray(dishes.id, [...new Set(candidates.map(({ dishId }) => dishId))])),
  ]);
  const byId = new Map(rows.map((row) => [row.dish.id, row]));
  const selected = new Map<string, DishCard>();
  for (const candidate of candidates) {
    const row = byId.get(candidate.dishId);
    if (!row || row.restaurant.id !== candidate.restaurantId || selected.has(candidate.dishId)) continue;
    if (candidate.price !== undefined && candidate.price !== row.dish.price) continue;
    const { decision, dish } = evaluateDish(row.dish, row.restaurant, profile, constraints.excludedAllergens, constraints);
    if (!decision.allowed || (constraints.maxEtaMinutes != null && dish.etaMinutes === null)) continue;
    selected.set(dish.id, {
      dishId: dish.id, name: dish.name, price: dish.price, vegType: dish.vegType,
      restaurantId: row.restaurant.id, restaurantName: sanitizeCatalogText(row.restaurant.name),
      city: sanitizeCatalogText(row.restaurant.city), open: true,
      ...(candidate.memoryReason ? { memoryReason: sanitizeCatalogText(candidate.memoryReason) } : {}),
    });
    if (selected.size === limit) break;
  }
  return [...selected.values()];
}
function countSafetyExclusion(counts: ExcludedCounts, reason: GuardrailReasonCode) {
  if (reason === 'DIET_CONFLICT') counts.diet++;
  else if (reason === 'ALLERGEN_CONFLICT') counts.allergen++;
  else if (reason === 'UNVERIFIED_DISH') counts.unverified++;
  else throw new Error('Unexpected catalog guardrail result');
}

function publicCache<Args extends unknown[], T>(read: (...args: Args) => Promise<T>, key: string) {
  const cached = unstable_cache(read, [key], { revalidate: 180, tags: ['catalog', 'restaurants'] });
  return async (...args: Args) => {
    if (process.env.NODE_ENV === 'test' || process.env.VITEST) return read(...args);
    try {
      return await cached(...args);
    } catch (error) {
      if (error instanceof Error && error.message.includes('incrementalCache missing in unstable_cache')) return read(...args);
      throw error;
    }
  };
}

async function loadCityCatalog(city: string | null, cuisine: string | null, minRating: number | null) {
  const rows = await getDb().select({ restaurant: publicRestaurant, dish: dishes }).from(restaurants)
    .leftJoin(dishes, eq(dishes.restaurantId, restaurants.id))
    .where(and(
      city ? sql`lower(${restaurants.city}) = ${city.toLowerCase()}` : undefined,
      cuisine ? sql`lower(${restaurants.cuisine}) = ${cuisine}` : undefined,
      minRating !== null ? sql`${restaurants.rating} >= ${minRating}` : undefined,
    )).orderBy(asc(restaurants.id), asc(dishes.id));
  const grouped = new Map<string, { restaurant: Restaurant; dishes: Dish[] }>();
  for (const { restaurant, dish } of rows) {
    let entry = grouped.get(restaurant.id);
    if (!entry) {
      entry = { restaurant, dishes: [] };
      grouped.set(restaurant.id, entry);
    }
    if (dish) entry.dishes.push(dish);
  }
  return [...grouped.values()];
}
const cityCatalog = publicCache(loadCityCatalog, 'city-catalog-v1');

async function loadMenuCatalog(restaurantId: string) {
  return getDb().select({ restaurant: publicRestaurant, dish: dishes }).from(restaurants)
    .leftJoin(dishes, eq(dishes.restaurantId, restaurants.id))
    .where(eq(restaurants.id, restaurantId)).orderBy(asc(dishes.id));
}
const menuCatalog = publicCache(loadMenuCatalog, 'menu-catalog-v1');

export async function searchRestaurants(userId: string, filters: unknown = {}, now = new Date()) {
  const parsed = searchFilters.parse(filters);
  const profile = await getProfile(userId);
  const candidates = await cityCatalog(profile.city, parsed.cuisine?.toLowerCase() ?? null, parsed.minRating ?? null);
  const excludedCounts = emptyCounts();
  // A standalone "spicy" asks for heat. Remaining terms still match names or cuisine.
  const queryWords = parsed.q?.toLowerCase().split(/\s+/) ?? [];
  const minSpice = parsed.minSpice ?? (queryWords.includes('spicy') ? 4 : undefined);
  const q = queryWords.filter((word) => word !== 'spicy').join(' ');
  const matches = candidates.flatMap(({ restaurant, dishes: rows }) => {
    const output = restaurantOutput(restaurant, now);
    const restaurantMatchesQuery = !q || output.name.toLowerCase().includes(q) || output.cuisine.toLowerCase().includes(q);
    const counts = emptyCounts();
    const matchingDishes: Array<ReturnType<typeof evaluateDish>['dish']> = [];
    for (const row of rows) {
      const { dish, decision } = evaluateDish(row, restaurant, profile, parsed.excludeAllergens);
      // Counts are disjoint: each dish contributes only its first exclusion.
      if (!decision.allowed) { countSafetyExclusion(counts, decision.reasonCode); continue; }
      if (parsed.veg === true && dish.vegType !== 'veg') { counts.diet++; continue; }
      if (parsed.maxPrice !== undefined && dish.price > parsed.maxPrice) { counts.price++; continue; }
      if (parsed.maxEta !== undefined && (dish.etaMinutes === null || dish.etaMinutes > parsed.maxEta)) { counts.eta++; continue; }
      if (minSpice !== undefined && dish.spiceLevel < minSpice) continue;
      if (parsed.maxSpice !== undefined && dish.spiceLevel > parsed.maxSpice) continue;
      if (!restaurantMatchesQuery && q && !dish.name.toLowerCase().includes(q)) continue;
      matchingDishes.push(dish);
    }
    for (const key of Object.keys(counts) as (keyof ExcludedCounts)[]) excludedCounts[key] += counts[key];
    if (!matchingDishes.length) return [];
    matchingDishes.sort((a, b) =>
      (parsed.minSpice === undefined ? 0 : b.spiceLevel - a.spiceLevel) ||
      b.rating - a.rating || a.price - b.price || a.id.localeCompare(b.id));
    const estimates = matchingDishes.map((dish) => dish.etaMinutes).filter((value): value is number => value !== null);
    return [{ ...output, etaMinutes: estimates.length ? Math.min(...estimates) : null, matchingDishes, excludedCounts: counts }];
  });
  matches.sort((a, b) =>
    Number(b.open) - Number(a.open) || b.rating - a.rating ||
    (a.etaMinutes ?? Number.MAX_SAFE_INTEGER) - (b.etaMinutes ?? Number.MAX_SAFE_INTEGER) ||
    a.id.localeCompare(b.id));
  // Resolve the existing ID cursor in the sorted results for the same filters.
  const anchor = parsed.cursor ? matches.findIndex((restaurant) => restaurant.id === parsed.cursor) : -1;
  if (parsed.cursor && anchor < 0) throw new CatalogQueryError();
  const end = anchor + 1 + parsed.limit;
  const page = matches.slice(anchor + 1, end);
  return {
    restaurants: page,
    // Aggregate exclusions describe the full query, independent of the page.
    excludedCounts,
    nextCursor: matches.length > end ? page[page.length - 1].id : null,
  };
}

export async function getRestaurantMenu(userId: string, restaurantId: string, filters: unknown = {}, now = new Date()) {
  const parsed = menuFilters.parse(filters);
  const [profile, rows] = await Promise.all([getProfile(userId), menuCatalog(restaurantId)]);
  const restaurant = rows[0]?.restaurant;
  if (!restaurant) throw new RestaurantNotFoundError();
  const permittedDishes: Array<ReturnType<typeof evaluateDish>['dish']> = [];
  const blockedDishes: Array<{ id: string; name: string; reasonCode: GuardrailReasonCode; message: string }> = [];
  for (const { dish: row } of rows) {
    if (!row) continue;
    const { dish, decision } = evaluateDish(row, restaurant, profile, parsed.excludeAllergens);
    if (!decision.allowed) {
      blockedDishes.push({ id: dish.id, name: dish.name, reasonCode: decision.reasonCode, message: decision.message });
    } else if ((parsed.maxPrice === undefined || dish.price <= parsed.maxPrice) &&
               (parsed.maxSpice === undefined || dish.spiceLevel <= parsed.maxSpice)) {
      permittedDishes.push(dish);
    }
  }
  return { restaurant: restaurantOutput(restaurant, now), permittedDishes, blockedDishes };
}
