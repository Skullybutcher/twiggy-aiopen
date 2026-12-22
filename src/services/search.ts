import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { z, ZodError } from 'zod';
import { getDb } from '@/db';
import { dishes, restaurants } from '@/db/schema';
import { checkDishGuardrails, normalizeAllergens, sanitizeCatalogText, stripUntrustedRestaurantFields } from '@/domain/guardrails';
import type { GuardrailReasonCode } from '@/domain/guardrails';
import { calculateEtaMinutes } from '@/domain/eta';
import { isRestaurantOpen } from '@/domain/hours';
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
type Restaurant = typeof restaurants.$inferSelect;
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

function restaurantOutput(row: Restaurant, now: Date) {
  const safe = stripUntrustedRestaurantFields(row);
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
function evaluateDish(row: Dish, restaurant: Restaurant, profile: Profile, excludeAllergens: string[] = []) {
  const parsedDiet = catalogDiet.safeParse(row.vegType);
  const vegType = parsedDiet.success ? parsedDiet.data : null;
  const location = userLocation(profile);
  const etaMinutes = location ? calculateEtaMinutes({
    prepMinutes: row.prepMinutes, from: { lat: restaurant.lat, lng: restaurant.lng }, to: location,
  }).etaMinutes : null;
  const decision = checkDishGuardrails({
    user: { diet: dietInput.parse(profile.diet), allergens: profile.allergens, defaultBudget: profile.defaultBudget },
    // Browsing checks dietary eligibility, not checkout budget or availability.
    constraints: { extraAllergens: excludeAllergens, budgetCap: Number.MAX_SAFE_INTEGER },
    cart: { restaurantId: null, currentTotal: 0 },
    dish: { id: row.id, restaurantId: row.restaurantId, price: row.price, vegType, jainFriendly: row.jainFriendly, allergens: row.allergens },
    quantity: 1, restaurantOpen: true, etaMinutes,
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
function countSafetyExclusion(counts: ExcludedCounts, reason: GuardrailReasonCode) {
  if (reason === 'DIET_CONFLICT') counts.diet++;
  else if (reason === 'ALLERGEN_CONFLICT') counts.allergen++;
  else if (reason === 'UNVERIFIED_DISH') counts.unverified++;
  else throw new Error('Unexpected catalog guardrail result');
}

export async function searchRestaurants(userId: string, filters: unknown = {}, now = new Date()) {
  const parsed = searchFilters.parse(filters);
  const profile = await getProfile(userId);
  const db = getDb();
  const candidates = await db.select().from(restaurants).where(and(
    profile.city ? sql`lower(${restaurants.city}) = ${profile.city.toLowerCase()}` : undefined,
    parsed.cuisine ? sql`lower(${restaurants.cuisine}) = ${parsed.cuisine.toLowerCase()}` : undefined,
    parsed.minRating !== undefined ? sql`${restaurants.rating} >= ${parsed.minRating}` : undefined,
  )).orderBy(asc(restaurants.id));
  const rows = candidates.length ? await db.select().from(dishes)
    .where(inArray(dishes.restaurantId, candidates.map((row) => row.id))).orderBy(asc(dishes.id)) : [];
  const grouped = new Map<string, Dish[]>();
  for (const dish of rows) {
    const group = grouped.get(dish.restaurantId) ?? [];
    group.push(dish); grouped.set(dish.restaurantId, group);
  }
  const excludedCounts = emptyCounts();
  // A standalone "spicy" asks for heat. Remaining terms still match names or cuisine.
  const queryWords = parsed.q?.toLowerCase().split(/\s+/) ?? [];
  const minSpice = parsed.minSpice ?? (queryWords.includes('spicy') ? 4 : undefined);
  const q = queryWords.filter((word) => word !== 'spicy').join(' ');
  const matches = candidates.flatMap((restaurant) => {
    const output = restaurantOutput(restaurant, now);
    const restaurantMatchesQuery = !q || output.name.toLowerCase().includes(q) || output.cuisine.toLowerCase().includes(q);
    const counts = emptyCounts();
    const matchingDishes: Array<ReturnType<typeof evaluateDish>['dish']> = [];
    for (const row of grouped.get(restaurant.id) ?? []) {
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
  const profile = await getProfile(userId);
  const db = getDb();
  const [restaurant] = await db.select().from(restaurants).where(eq(restaurants.id, restaurantId)).limit(1);
  if (!restaurant) throw new RestaurantNotFoundError();
  const rows = await db.select().from(dishes).where(eq(dishes.restaurantId, restaurantId)).orderBy(asc(dishes.id));
  const permittedDishes: Array<ReturnType<typeof evaluateDish>['dish']> = [];
  const blockedDishes: Array<{ id: string; name: string; reasonCode: GuardrailReasonCode; message: string }> = [];
  for (const row of rows) {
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
