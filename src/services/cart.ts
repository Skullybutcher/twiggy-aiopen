import { randomUUID } from 'node:crypto';
import { asc, eq, sql } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import { z } from 'zod';
import { getDb } from '@/db';
import { cartItems, carts, dishes, restaurants } from '@/db/schema';
import { checkDishGuardrails, normalizeAllergens, sanitizeCatalogText, stripUntrustedRestaurantFields } from '@/domain/guardrails';
import type { GuardrailResult } from '@/domain/guardrails';
import { calculateEtaMinutes, cartPrepMinutes } from '@/domain/eta';
import { isRestaurantOpen } from '@/domain/hours';
import { cityCentres, cityInput, dietInput, getProfile } from '@/services/profile';

type Profile = Awaited<ReturnType<typeof getProfile>>;
type Dish = typeof dishes.$inferSelect;
type Restaurant = typeof restaurants.$inferSelect;
const catalogDiet = z.enum(['veg', 'egg', 'nonveg']);
export const cartItemInput = z.strictObject({
  dishId: z.string().trim().min(1).max(100),
  quantity: z.number().int().min(0).max(20),
  maxTotal: z.number().int().positive().max(2147483647).optional(),
  replaceCart: z.boolean().optional(),
  extraAllergens: z.array(z.string().trim().min(1)).transform(normalizeAllergens).optional(),
});

export class GuardrailError extends Error {
  readonly reasonCode: Extract<GuardrailResult, { allowed: false }>['reasonCode'];
  readonly details?: Record<string, unknown>;
  constructor(result: Extract<GuardrailResult, { allowed: false }>) {
    super(result.message); this.name = 'GuardrailError';
    this.reasonCode = result.reasonCode; this.details = result.details;
  }
}
export class DishNotFoundError extends Error {
  constructor() { super('Dish not found'); }
}
export class CartConcurrencyError extends Error {
  constructor() { super('Cart changed during the request. Please try again.'); }
}

async function loadState(userId: string) {
  // A single SQL snapshot keeps the version, restaurant, items and prices coherent.
  const rows = await getDb().select({ cart: carts, restaurant: restaurants, item: cartItems, dish: dishes })
    .from(carts).leftJoin(restaurants, eq(restaurants.id, carts.restaurantId))
    .leftJoin(cartItems, eq(cartItems.cartId, carts.id)).leftJoin(dishes, eq(dishes.id, cartItems.dishId))
    .where(eq(carts.userId, userId)).orderBy(asc(cartItems.id));
  return {
    cart: rows[0]?.cart ?? null,
    restaurant: rows[0]?.restaurant ?? null,
    entries: rows.flatMap((row) => row.item && row.dish ? [{ item: row.item, dish: row.dish }] : []),
  };
}
type CartState = Awaited<ReturnType<typeof loadState>>;
function totalOf(state: CartState): number {
  return state.entries.reduce((total, entry) => total + entry.dish.price * entry.item.quantity, 0);
}
function locationOf(profile: Profile) {
  if (profile.lat !== null && profile.lng !== null) return { lat: profile.lat, lng: profile.lng };
  const city = cityInput.safeParse(profile.city);
  return city.success ? cityCentres[city.data] : null;
}
function etaFor(profile: Profile, restaurant: Restaurant, prepMinutes: number): number | null {
  const to = locationOf(profile);
  return to ? calculateEtaMinutes({ prepMinutes, from: { lat: restaurant.lat, lng: restaurant.lng }, to }).etaMinutes : null;
}
function check(profile: Profile, dish: Dish, restaurant: Restaurant, state: CartState, quantity: number,
  cap: number, now: Date, replacing = false, extraAllergens: string[] = []) {
  const veg = catalogDiet.safeParse(dish.vegType);
  const oldItem = state.entries.find((entry) => entry.dish.id === dish.id);
  return checkDishGuardrails({
    user: { diet: dietInput.parse(profile.diet), allergens: profile.allergens, defaultBudget: profile.defaultBudget },
    constraints: { budgetCap: cap, extraAllergens },
    cart: {
      restaurantId: state.cart?.restaurantId ?? null,
      currentTotal: replacing ? 0 : totalOf(state),
      currentItemSubtotal: replacing ? 0 : oldItem ? oldItem.dish.price * oldItem.item.quantity : 0,
    },
    dish: { id: dish.id, restaurantId: dish.restaurantId, price: dish.price, vegType: veg.success ? veg.data : null, jainFriendly: dish.jainFriendly, allergens: dish.allergens },
    quantity, restaurantOpen: isRestaurantOpen(restaurant.isOpen, restaurant.openHours, now),
    etaMinutes: etaFor(profile, restaurant, dish.prepMinutes), replaceCart: replacing,
  });
}
function restaurantOutput(restaurant: Restaurant, now: Date) {
  const safe = stripUntrustedRestaurantFields(restaurant);
  return {
    id: safe.id, name: sanitizeCatalogText(safe.name), city: sanitizeCatalogText(safe.city),
    cuisine: sanitizeCatalogText(safe.cuisine), rating: safe.rating,
    open: isRestaurantOpen(safe.isOpen, safe.openHours, now), openHours: safe.openHours, priceBand: safe.priceBand,
  };
}

export async function viewCart(userId: string, now = new Date()) {
  const [profile, state] = await Promise.all([getProfile(userId), loadState(userId)]);
  const items = state.entries.map(({ dish, item }) => ({
    dishId: dish.id, name: sanitizeCatalogText(dish.name), unitPrice: dish.price,
    quantity: item.quantity, subtotal: dish.price * item.quantity, prepMinutes: dish.prepMinutes,
  }));
  const warnings = new Set<string>();
  let requiresHighValueAck = false;
  if (state.restaurant) {
    for (const { dish, item } of state.entries) {
      const result = check(profile, dish, state.restaurant, state, item.quantity, state.cart?.budgetCap ?? profile.defaultBudget, now);
      if (!result.allowed) warnings.add(`${sanitizeCatalogText(dish.name)}: ${result.message}`);
      else {
        result.warnings.forEach((warning) => warnings.add(warning));
        requiresHighValueAck ||= result.requiresHighValueAck;
      }
    }
  }
  const prepMinutes = cartPrepMinutes(items.map((item) => item.prepMinutes));
  return {
    cartId: state.cart?.id ?? null, version: state.cart?.version ?? 0,
    restaurant: state.restaurant && items.length ? restaurantOutput(state.restaurant, now) : null,
    items, total: totalOf(state), budgetCap: state.cart?.budgetCap ?? null,
    etaMinutes: state.restaurant && items.length ? etaFor(profile, state.restaurant, prepMinutes) : null,
    warnings: [...warnings], requiresHighValueAck,
  };
}

function updateCartStatement(userId: string, state: CartState, restaurantId: string | null, cap: number | null): SQL {
  if (!state.cart) {
    return sql`INSERT INTO ${carts} ("id", "user_id", "restaurant_id", "budget_cap", "version")
      VALUES (${randomUUID()}, ${userId}, ${restaurantId}, ${cap}, 1)
      ON CONFLICT ("user_id") DO NOTHING RETURNING "id"`;
  }
  return sql`UPDATE ${carts} SET "restaurant_id" = ${restaurantId}, "budget_cap" = ${cap},
      "version" = "version" + 1, "updated_at" = now()
      WHERE "id" = ${state.cart.id} AND "user_id" = ${userId} AND "version" = ${state.cart.version}
      RETURNING "id"`;
}

async function removeItems(userId: string, dishId: string | undefined, now: Date) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const state = await loadState(userId);
    if (!state.cart) return viewCart(userId, now);
    const remaining = dishId === undefined ? [] : state.entries.filter((entry) => entry.dish.id !== dishId);
    const mutation = updateCartStatement(userId, state, remaining.length ? state.cart.restaurantId : null, remaining.length ? state.cart.budgetCap : null);
    const condition = dishId === undefined ? sql`true` : sql`"dish_id" = ${dishId}`;
    const result = await getDb().execute(sql`
      WITH changed AS (${mutation}),
      removed AS (DELETE FROM ${cartItems} WHERE "cart_id" IN (SELECT "id" FROM changed) AND ${condition} RETURNING "id")
      SELECT "id" FROM changed`);
    if (result.rows.length) return viewCart(userId, now);
  }
  throw new CartConcurrencyError();
}

export async function setCartItem(userId: string, input: unknown, now = new Date()) {
  const parsed = cartItemInput.parse(input);
  // Removing an item remains possible when the restaurant is closed or a profile changed.
  if (parsed.quantity === 0) return removeItems(userId, parsed.dishId, now);
  for (let attempt = 0; attempt < 5; attempt++) {
    const [profile, state, targets] = await Promise.all([
      getProfile(userId), loadState(userId),
      getDb().select({ dish: dishes, restaurant: restaurants }).from(dishes)
        .innerJoin(restaurants, eq(restaurants.id, dishes.restaurantId)).where(eq(dishes.id, parsed.dishId)).limit(1),
    ]);
    const target = targets[0];
    if (!target) throw new DishNotFoundError();
    const replacing = parsed.replaceCart === true && state.cart?.restaurantId !== target.restaurant.id;
    const cap = parsed.maxTotal ?? state.cart?.budgetCap ?? profile.defaultBudget;
    const result = check(profile, target.dish, target.restaurant, state, parsed.quantity, cap, now, replacing, parsed.extraAllergens);
    if (!result.allowed) throw new GuardrailError(result);
    const mutation = updateCartStatement(userId, state, target.restaurant.id, cap);
    // One parameterized SQL statement is atomic over Neon HTTP. Only the successful
    // version update can change items; losing requests reload and recheck guardrails.
    // On a restaurant switch the deleted rows and inserted dish are disjoint.
    const written = await getDb().execute(sql`
      WITH changed AS (${mutation}),
      removed AS (DELETE FROM ${cartItems} WHERE "cart_id" IN (SELECT "id" FROM changed) AND ${replacing} RETURNING "id")
      INSERT INTO ${cartItems} ("id", "cart_id", "dish_id", "quantity", "added_by")
      SELECT ${randomUUID()}::uuid, "id", ${target.dish.id}, ${parsed.quantity}, ${userId}::uuid FROM changed
      ON CONFLICT ("cart_id", "dish_id") DO UPDATE SET "quantity" = EXCLUDED."quantity", "added_by" = EXCLUDED."added_by"
      RETURNING "cart_id"`);
    if (written.rows.length) return viewCart(userId, now);
  }
  throw new CartConcurrencyError();
}

export async function clearCart(userId: string) {
  return removeItems(userId, undefined, new Date());
}
