import { randomUUID } from 'node:crypto';
import { and, asc, eq, sql } from 'drizzle-orm';
import type { SQL } from 'drizzle-orm';
import { z } from 'zod';
import { getDb } from '@/db';
import { cartItems, carts, dishes, groupSessions, profiles, restaurants } from '@/db/schema';
import { budgetCapWarning, checkDishGuardrails, normalizeAllergens, sanitizeCatalogText, stripUntrustedRestaurantFields, tightenEtaLimit } from '@/domain/guardrails';
import type { GuardrailResult } from '@/domain/guardrails';
import { calculateEtaMinutes, cartPrepMinutes } from '@/domain/eta';
import { getHoursWarning, isRestaurantOpen } from '@/domain/hours';
import { cityCentres, cityInput, dietInput, ProfileNotFoundError } from '@/services/profile';

type Profile = typeof profiles.$inferSelect;
type Dish = typeof dishes.$inferSelect;
type Restaurant = typeof restaurants.$inferSelect;
const catalogDiet = z.enum(['veg', 'egg', 'nonveg']);
export const cartItemInput = z.strictObject({
  dishId: z.string().trim().min(1).max(100),
  quantity: z.number().int().min(0).max(20),
  maxTotal: z.number().int().positive().max(2147483647).optional(),
  maxEtaMinutes: z.number().int().positive().max(2147483647).optional(),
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

function stateQuery(userId: string) {
  // A single SQL snapshot keeps the version, restaurant, items and prices coherent.
  return getDb().select({ cart: carts, restaurant: restaurants, item: cartItems, dish: dishes,
    dishRevision: sql<string | null>`"dishes".xmin::text` })
    .from(carts).leftJoin(restaurants, eq(restaurants.id, carts.restaurantId))
    .leftJoin(cartItems, eq(cartItems.cartId, carts.id)).leftJoin(dishes, eq(dishes.id, cartItems.dishId))
    .where(eq(carts.userId, userId)).orderBy(asc(cartItems.id));
}

function cartState(rows: Awaited<ReturnType<typeof stateQuery>>) {
  return {
    cart: rows[0]?.cart ?? null,
    restaurant: rows[0]?.restaurant ?? null,
    entries: rows.flatMap((row) => row.item && row.dish ? [{ item: row.item, dish: row.dish }] : []),
  };
}
type CartState = ReturnType<typeof cartState>;
const profileQuery = (userId: string) => getDb().select().from(profiles).where(eq(profiles.userId, userId)).limit(1);
type CartLimits = Pick<typeof carts.$inferSelect, 'budgetCap' | 'excludedAllergens' | 'maxEtaMinutes'>;
type CartLine = { dish: Dish; quantity: number };
const emptyLimits: CartLimits = { budgetCap: null, excludedAllergens: [], maxEtaMinutes: null };

function locationOf(profile: Profile) {
  if (profile.lat !== null && profile.lng !== null) return { lat: profile.lat, lng: profile.lng };
  const city = cityInput.safeParse(profile.city);
  return city.success ? cityCentres[city.data] : null;
}
function etaFor(profile: Profile, restaurant: Restaurant, prepMinutes: number): number | null {
  const to = locationOf(profile);
  return to ? calculateEtaMinutes({ prepMinutes, from: { lat: restaurant.lat, lng: restaurant.lng }, to }).etaMinutes : null;
}
function checkCartItems(profile: Profile, restaurant: Restaurant, restaurantId: string | null,
  lines: CartLine[], limits: CartLimits) {
  const total = lines.reduce((sum, { dish, quantity }) => sum + dish.price * quantity, 0);
  const etaMinutes = lines.length
    ? etaFor(profile, restaurant, cartPrepMinutes(lines.map(({ dish }) => dish.prepMinutes)))
    : null;
  const restaurantOpen = isRestaurantOpen(restaurant.isOpen);
  const user = { diet: dietInput.parse(profile.diet), allergens: profile.allergens, defaultBudget: profile.defaultBudget };
  const decisions = lines.map(({ dish, quantity }) => {
    const veg = catalogDiet.safeParse(dish.vegType);
    const result = checkDishGuardrails({
      user, userCity: profile.city, restaurantCity: restaurant.city,
      constraints: { budgetCap: limits.budgetCap, extraAllergens: limits.excludedAllergens, maxEtaMinutes: limits.maxEtaMinutes },
      cart: { restaurantId, currentTotal: total, currentItemSubtotal: dish.price * quantity },
      dish: { id: dish.id, restaurantId: dish.restaurantId, price: dish.price, vegType: veg.success ? veg.data : null, jainFriendly: dish.jainFriendly, allergens: dish.allergens },
      quantity, restaurantOpen, etaMinutes,
    });
    return { dish, result };
  });
  return { decisions, etaMinutes };
}
function restaurantOutput(restaurant: Restaurant) {
  const safe = stripUntrustedRestaurantFields(restaurant);
  return {
    id: safe.id, name: sanitizeCatalogText(safe.name), city: sanitizeCatalogText(safe.city),
    cuisine: sanitizeCatalogText(safe.cuisine), rating: safe.rating,
    open: isRestaurantOpen(safe.isOpen), openHours: safe.openHours, priceBand: safe.priceBand,
  };
}

export async function viewCart(userId: string, now = new Date()) {
  const [[profile], rows] = await getDb().batch([profileQuery(userId), stateQuery(userId)]);
  if (!profile) throw new ProfileNotFoundError();
  const state = cartState(rows);
  const items = state.entries.map(({ dish, item }) => ({
    dishId: dish.id, name: sanitizeCatalogText(dish.name), unitPrice: dish.price,
    ...(item.addedByName ? { addedByName: item.addedByName } : {}),
    quantity: item.quantity, subtotal: dish.price * item.quantity, prepMinutes: dish.prepMinutes,
  }));
  const warnings = new Set<string>();
  const limits = state.cart ?? emptyLimits;
  const budgetWarning = budgetCapWarning(limits.budgetCap, profile.defaultBudget);
  if (budgetWarning) warnings.add(budgetWarning);
  let requiresHighValueAck = false;
  let etaMinutes: number | null = null;
  if (state.restaurant) {
    const hoursWarning = getHoursWarning(state.restaurant.isOpen, state.restaurant.openHours, now);
    if (hoursWarning) warnings.add(hoursWarning);
    const lines = state.entries.map(({ dish, item }) => ({ dish, quantity: item.quantity }));
    const checked = checkCartItems(profile, state.restaurant, state.restaurant.id, lines, limits);
    etaMinutes = checked.etaMinutes;
    for (const { dish, result } of checked.decisions) {
      if (!result.allowed) warnings.add(`${sanitizeCatalogText(dish.name)}: ${result.message}`);
      else {
        result.warnings.forEach((warning) => warnings.add(warning));
        requiresHighValueAck ||= result.requiresHighValueAck;
      }
    }
  }
  return {
    cartId: state.cart?.id ?? null, version: state.cart?.version ?? 0,
    restaurant: state.restaurant && items.length ? restaurantOutput(state.restaurant) : null,
    items, total: items.reduce((sum, item) => sum + item.subtotal, 0), budgetCap: limits.budgetCap,
    excludedAllergens: limits.excludedAllergens, maxEtaMinutes: limits.maxEtaMinutes, etaMinutes,
    warnings: [...warnings], requiresHighValueAck,
  };
}

function updateCartStatement(userId: string, state: CartState, restaurantId: string | null, limits: CartLimits): SQL {
  const allergens = sql`ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(limits.excludedAllergens)}::jsonb))`;
  if (!state.cart) {
    return sql`INSERT INTO ${carts} ("id", "user_id", "restaurant_id", "budget_cap", "excluded_allergens", "max_eta_minutes", "version")
      VALUES (${randomUUID()}, ${userId}, ${restaurantId}, ${limits.budgetCap}, ${allergens}, ${limits.maxEtaMinutes}, 1)
      ON CONFLICT ("user_id") DO NOTHING RETURNING "id"`;
  }
  return sql`UPDATE ${carts} SET "restaurant_id" = ${restaurantId}, "budget_cap" = ${limits.budgetCap},
      "excluded_allergens" = ${allergens}, "max_eta_minutes" = ${limits.maxEtaMinutes},
      "version" = "version" + 1, "updated_at" = now()
      WHERE "id" = ${state.cart.id} AND "user_id" = ${userId} AND "version" = ${state.cart.version}
      RETURNING "id"`;
}

type CartItemInput = z.output<typeof cartItemInput>;
function cartLimits(current: CartLimits, input: Pick<CartItemInput, 'maxTotal' | 'extraAllergens' | 'maxEtaMinutes'>): CartLimits {
  return {
    budgetCap: input.maxTotal ?? current.budgetCap,
    excludedAllergens: normalizeAllergens([...current.excludedAllergens, ...(input.extraAllergens ?? [])]),
    maxEtaMinutes: tightenEtaLimit(current.maxEtaMinutes, input.maxEtaMinutes),
  };
}

async function removeItems(userId: string, dishId: string | undefined, now: Date,
  input: Pick<CartItemInput, 'extraAllergens' | 'maxEtaMinutes'> = {}) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const state = cartState(await stateQuery(userId));
    if (!state.cart) return viewCart(userId, now);
    const remaining = dishId === undefined ? [] : state.entries.filter((entry) => entry.dish.id !== dishId);
    const { extraAllergens, maxEtaMinutes } = input;
    const limits = remaining.length ? cartLimits(state.cart, { extraAllergens, maxEtaMinutes }) : emptyLimits;
    const mutation = updateCartStatement(userId, state, remaining.length ? state.cart.restaurantId : null, limits);
    const condition = dishId === undefined ? sql`true` : sql`"dish_id" = ${dishId}`;
    const result = await getDb().execute(sql`
      WITH changed AS (${mutation}),
      removed AS (DELETE FROM ${cartItems} WHERE "cart_id" IN (SELECT "id" FROM changed) AND ${condition} RETURNING "id"),
      closed_groups AS (UPDATE ${groupSessions} SET closed_at=now() WHERE cart_id IN (SELECT id FROM changed)
        AND ${!remaining.length} AND closed_at IS NULL RETURNING id)
      SELECT "id" FROM changed`);
    if (result.rows.length) return viewCart(userId, now);
  }
  throw new CartConcurrencyError();
}

export async function setCartItem(userId: string, input: unknown, now = new Date(), options: { tightenBudget?: boolean } = {}) {
  const parsed = cartItemInput.parse(input);
  // Removing an item remains possible when the restaurant is closed or a profile changed.
  if (parsed.quantity === 0) return removeItems(userId, parsed.dishId, now, parsed);
  for (let attempt = 0; attempt < 5; attempt++) {
    const [[profile], rows, [target]] = await getDb().batch([
      profileQuery(userId), stateQuery(userId),
      getDb().select({ dish: dishes, restaurant: restaurants }).from(dishes)
        .innerJoin(restaurants, eq(restaurants.id, dishes.restaurantId)).where(eq(dishes.id, parsed.dishId)).limit(1),
    ]);
    if (!profile) throw new ProfileNotFoundError();
    const state = cartState(rows);
    if (!target) throw new DishNotFoundError();
    const currentRestaurantId = state.cart?.restaurantId ?? null;
    const replacing = parsed.replaceCart === true && currentRestaurantId !== null && currentRestaurantId !== target.restaurant.id;
    const currentLimits = state.cart ?? emptyLimits;
    const limits = cartLimits(replacing ? { ...currentLimits, budgetCap: null } : currentLimits, parsed);
    if (options.tightenBudget && parsed.maxTotal !== undefined) {
      limits.budgetCap = Math.min(parsed.maxTotal, profile.defaultBudget, currentLimits.budgetCap ?? profile.defaultBudget);
    }
    const lines = [{ dish: target.dish, quantity: parsed.quantity }];
    if (!replacing) {
      for (const { dish, item } of state.entries) {
        if (dish.id !== target.dish.id) lines.push({ dish, quantity: item.quantity });
      }
    }
    const restaurantId = replacing ? target.restaurant.id : currentRestaurantId;
    const { decisions } = checkCartItems(profile, target.restaurant, restaurantId, lines, limits);
    const blocked = decisions.find(({ result }) => !result.allowed)?.result;
    if (blocked && !blocked.allowed) {
      const excludedAllergens = normalizeAllergens([...currentLimits.excludedAllergens, ...(parsed.extraAllergens ?? [])]);
      if (excludedAllergens.length !== currentLimits.excludedAllergens.length) {
        const saved = await getDb().execute(updateCartStatement(userId, state, currentRestaurantId,
          { ...currentLimits, excludedAllergens }));
        if (!saved.rows.length) continue;
      }
      throw new GuardrailError(blocked);
    }
    const mutation = updateCartStatement(userId, state, target.restaurant.id, limits);
    // One parameterized SQL statement is atomic over Neon HTTP. Only the successful
    // version update can change items; losing requests reload and recheck guardrails.
    const written = await getDb().execute(sql`
      WITH changed AS (${mutation}),
      removed AS (DELETE FROM ${cartItems} WHERE "cart_id" IN (SELECT "id" FROM changed) AND ${replacing} AND "dish_id" <> ${target.dish.id} RETURNING "id"),
      closed_groups AS (UPDATE ${groupSessions} SET closed_at=now() WHERE cart_id IN (SELECT id FROM changed)
        AND ${replacing} AND closed_at IS NULL RETURNING id)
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

export class GroupCartClosedError extends Error {
  constructor() { super('This group cart is no longer accepting additions.'); }
}

type GroupCart = { id: string; cartId: string; hostId: string; restaurantId: string; shareTokenHash: string };

function groupCartState(group: GroupCart, rows: Awaited<ReturnType<typeof stateQuery>>) {
  const state = cartState(rows);
  if (!state.cart || state.cart.id !== group.cartId || state.restaurant?.id !== group.restaurantId) {
    throw new GroupCartClosedError();
  }
  return { ...state, cart: state.cart, restaurant: state.restaurant };
}

function groupLines(entries: CartState['entries'], dish: Dish, increment: number) {
  const quantity = increment + (entries.find(line => line.dish.id === dish.id)?.item.quantity ?? 0);
  const lines = entries.filter(line => line.dish.id !== dish.id)
    .map(line => ({ dish: line.dish, quantity: line.item.quantity }));
  return { quantity, lines: [...lines, { dish, quantity }] };
}

export async function viewGroupCart(group: GroupCart, includeMenu = true) {
  const db = getDb();
  const menu = db.select().from(dishes).where(eq(dishes.restaurantId, group.restaurantId)).orderBy(asc(dishes.id));
  const [[profile], rows, choices = []] = includeMenu
    ? await db.batch([profileQuery(group.hostId), stateQuery(group.hostId), menu])
    : await db.batch([profileQuery(group.hostId), stateQuery(group.hostId)]);
  if (!profile) throw new ProfileNotFoundError();
  const { cart, restaurant, entries } = groupCartState(group, rows);
  const budgetCap = cart.budgetCap ?? profile.defaultBudget;
  const items = entries.map(({ dish, item }) => ({
    dishId: dish.id, name: sanitizeCatalogText(dish.name), quantity: item.quantity,
    subtotal: dish.price * item.quantity, addedByName: item.addedByName,
  }));
  const total = items.reduce((sum, item) => sum + item.subtotal, 0);
  const permittedDishes = choices.flatMap(dish => {
    const { quantity, lines } = groupLines(entries, dish, 1);
    if (quantity > 20 || checkCartItems(profile, restaurant, restaurant.id, lines, cart)
      .decisions.some(({ result }) => !result.allowed)) return [];
    return [{ id: dish.id, name: sanitizeCatalogText(dish.name), price: dish.price }];
  });
  return {
    restaurant: restaurantOutput(restaurant), permittedDishes,
    cart: { version: cart.version, items, total, budgetCap, budgetRemaining: Math.max(0, budgetCap - total) },
  };
}

export const guestItemInput = z.strictObject({
  guestName: z.string().trim().min(1).max(40).regex(/^[^\p{Cc}\p{Cf}]+$/u),
  dishId: cartItemInput.shape.dishId,
  quantity: z.number().int().min(1).max(5),
});

export async function addGroupCartItem(group: GroupCart, input: z.input<typeof guestItemInput>) {
  const { guestName, dishId, quantity: increment } = guestItemInput.parse(input);
  const db = getDb();
  for (let attempt = 0; attempt < 5; attempt++) {
    const [[owner], rows, [target]] = await db.batch([
      db.select({ profile: profiles, revision: sql<string>`"profiles".xmin::text` })
        .from(profiles).where(eq(profiles.userId, group.hostId)).limit(1),
      stateQuery(group.hostId),
      db.select({ dish: dishes, restaurant: restaurants, dishRevision: sql<string>`"dishes".xmin::text`,
        restaurantRevision: sql<string>`"restaurants".xmin::text` })
        .from(dishes).innerJoin(restaurants, eq(dishes.restaurantId, restaurants.id))
        .where(and(eq(dishes.id, dishId), eq(dishes.restaurantId, group.restaurantId))).limit(1),
    ]);
    if (!owner) throw new ProfileNotFoundError();
    if (!target) throw new DishNotFoundError();
    const { cart, entries } = groupCartState(group, rows);
    const restaurant = target.restaurant;
    const { quantity, lines } = groupLines(entries, target.dish, increment);
    if (quantity <= 20) {
      const blocked = checkCartItems(owner.profile, restaurant, restaurant.id, lines, cart)
        .decisions.find(({ result }) => !result.allowed)?.result;
      if (blocked && !blocked.allowed) throw new GuardrailError(blocked);
    }
    // Lock cart first, as checkout does. Then validate invite and the exact profile/catalogue rows checked above.
    const revisions = new Map(rows.flatMap(row => row.dish ? [[row.dish.id, row.dishRevision] as const] : []));
    if (revisions.has(dishId) && revisions.get(dishId) !== target.dishRevision) continue;
    revisions.set(dishId, target.dishRevision);
    const snapshot = JSON.stringify([...revisions].map(([id, revision]) => ({ id, revision })));
    const result = await db.execute(sql`
      WITH locked_cart AS MATERIALIZED (
        SELECT id FROM ${carts}
        WHERE id=${cart.id} AND user_id=${group.hostId} AND restaurant_id=${group.restaurantId} AND version=${cart.version}
        FOR UPDATE
      ), invite AS MATERIALIZED (
        SELECT g.id FROM ${groupSessions} g JOIN locked_cart c ON c.id=g.cart_id
        WHERE g.id=${group.id} AND g.host_id=${group.hostId} AND g.restaurant_id=${group.restaurantId}
          AND g.share_token_hash=${group.shareTokenHash} AND g.closed_at IS NULL AND g.expires_at>clock_timestamp()
        FOR UPDATE OF g
      ), profile_lock AS MATERIALIZED (
        SELECT p.xmin::text AS revision FROM ${profiles} p CROSS JOIN invite WHERE p.user_id=${group.hostId} FOR SHARE OF p
      ), restaurant_lock AS MATERIALIZED (
        SELECT r.xmin::text AS revision FROM ${restaurants} r CROSS JOIN profile_lock WHERE r.id=${group.restaurantId} FOR SHARE OF r
      ), dish_lock AS MATERIALIZED (
        SELECT d.id, d.xmin::text AS revision FROM ${dishes} d
          JOIN jsonb_to_recordset(${snapshot}::jsonb) AS wanted(id text, revision text) ON d.id=wanted.id
          CROSS JOIN restaurant_lock ORDER BY d.id FOR SHARE OF d
      ), checked AS (
        SELECT 1 FROM profile_lock p CROSS JOIN restaurant_lock r
        WHERE p.revision=${owner.revision} AND r.revision=${target.restaurantRevision}
          AND (SELECT count(*) FROM dish_lock l JOIN jsonb_to_recordset(${snapshot}::jsonb) AS wanted(id text, revision text)
            ON l.id=wanted.id AND l.revision=wanted.revision)=${revisions.size}
      ), changed AS (
        UPDATE ${carts} SET version=version+1, updated_at=now()
        WHERE id IN (SELECT id FROM locked_cart) AND EXISTS (SELECT 1 FROM checked) AND ${quantity}<=20 RETURNING id
      ), written AS (
        INSERT INTO ${cartItems} (id,cart_id,dish_id,quantity,added_by_name)
        SELECT ${randomUUID()}::uuid,id,${dishId},${quantity},${guestName} FROM changed
        ON CONFLICT (cart_id,dish_id) DO UPDATE SET quantity=EXCLUDED.quantity, added_by_name=EXCLUDED.added_by_name
        RETURNING id
      ) SELECT EXISTS (SELECT 1 FROM invite) AS active,
        EXISTS (SELECT 1 FROM locked_cart) AS locked, EXISTS (SELECT 1 FROM written) AS written`);
    const [written] = result.rows;
    if (written.written) return;
    if (written.locked && !written.active) throw new GroupCartClosedError();
    if (written.active && quantity > 20) throw new GroupCartQuantityError();
  }
  throw new CartConcurrencyError();
}

export class GroupCartQuantityError extends Error {
  constructor() { super('A cart can hold at most 20 of the same dish.'); }
}
