import { createHash, randomUUID } from 'node:crypto';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { getDb } from '@/db';
import { cartItems, carts, confirmations, dishes, groupSessions, profiles, restaurants, orderEvents, orderItems, orders } from '@/db/schema';
import { canCancelOrder, deriveOrderProgress, ORDER_PROGRESSION } from '@/domain/lifecycle';
import type { OrderStatus } from '@/domain/lifecycle';
import { budgetCapWarning, checkDishGuardrails, normalizeAllergens, sanitizeCatalogText, tightenEtaLimit } from '@/domain/guardrails';
import { assertSameOrigin, authErrorResponse, getSessionUser } from '@/services/auth';
import { authenticateBearerToken } from '@/services/tokens';

import type { GuardrailReasonCode } from '@/domain/guardrails';
import { calculateEtaMinutes, cartPrepMinutes } from '@/domain/eta';
import { getHoursWarning, isRestaurantOpen } from '@/domain/hours';
import { refreshTasteProfile } from '@/services/taste-profile';
import { cityCentres, cityInput, dietInput, ProfileNotFoundError } from '@/services/profile';

const statusInput = z.enum([...ORDER_PROGRESSION, 'CANCELLED']);
const orderIdInput = z.uuid();
type Order = Omit<typeof orders.$inferSelect, 'status'> & { status: OrderStatus };
type Event = { status: OrderStatus; at: Date };

export class NotFoundError extends Error {
  constructor() { super('Order not found'); }
}
export class OrderNotCancellableError extends Error {
  readonly reasonCode = 'ORDER_NOT_CANCELLABLE';
  constructor(readonly status: OrderStatus) { super('Order can only be cancelled while PLACED or ACCEPTED'); }
}
class OrderConcurrencyError extends Error {
  constructor() { super('Order changed during the request. Please try again.'); }
}

export function parseSimSpeed(value: string | undefined = process.env.SIM_SPEED): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
}

async function ownedOrder(userId: string, orderId: string): Promise<Order> {
  const [order] = await getDb().select().from(orders).where(and(eq(orders.id, orderId), eq(orders.userId, userId))).limit(1);
  if (!order) throw new NotFoundError();
  return { ...order, status: statusInput.parse(order.status) };
}

async function persistTransition(userId: string, order: Order, nextStatus: OrderStatus, events: Event[]): Promise<boolean> {
  const eventValues = sql.join(events.map((event) => sql`(${randomUUID()}::uuid, ${event.status}::text, ${event.at.toISOString()}::timestamptz)`), sql`, `);
  // Conditional status change and event append commit together over Neon HTTP.
  // A losing reader/canceller inserts no events and must reload persisted state.
  const result = await getDb().execute(sql`
    WITH changed AS (
      UPDATE ${orders} SET "status" = ${nextStatus}
      WHERE "id" = ${order.id} AND "user_id" = ${userId} AND "status" = ${order.status}
      RETURNING "id"
    )
    INSERT INTO ${orderEvents} ("id", "order_id", "status", "at")
    SELECT incoming.id, changed.id, incoming.status, incoming.at
    FROM changed CROSS JOIN (VALUES ${eventValues}) AS incoming(id, status, at)
    RETURNING "order_id"`);
  return result.rows.length > 0;
}

async function advanceOwnedOrder(userId: string, orderId: string, now: Date, simSpeed: number): Promise<Order> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const order = await ownedOrder(userId, orderId);
    const progress = deriveOrderProgress({ placedAt: order.placedAt, persistedStatus: order.status, now, simSpeed });
    if (!progress.missedEvents.length) return order;
    if (await persistTransition(userId, order, progress.status, progress.missedEvents)) return { ...order, status: progress.status };
  }
  throw new OrderConcurrencyError();
}

async function orderView(userId: string, orderId: string, now: Date, simSpeed: number) {
  // One snapshot keeps the returned status and timeline consistent even while
  // another request advances or cancels the order. Deduplicate the joined rows.
  const rows = await getDb().select({ order: orders, item: orderItems, event: orderEvents, restaurantName: restaurants.name }).from(orders)
    .innerJoin(restaurants, eq(restaurants.id, orders.restaurantId))
    .leftJoin(orderItems, eq(orderItems.orderId, orders.id))
    .leftJoin(orderEvents, eq(orderEvents.orderId, orders.id))
    .where(and(eq(orders.id, orderId), eq(orders.userId, userId)))
    .orderBy(asc(orderEvents.at), asc(orderEvents.id), asc(orderItems.id));
  if (!rows.length) throw new NotFoundError();
  const order = rows[0].order;
  const status = statusInput.parse(order.status);
  const items = new Map<string, typeof orderItems.$inferSelect>();
  const events = new Map<string, Event>();
  for (const row of rows) {
    if (row.item) items.set(row.item.id, { ...row.item, name: sanitizeCatalogText(row.item.name) });
    if (row.event) events.set(row.event.id, { status: statusInput.parse(row.event.status), at: row.event.at });
  }
  // At an exact transition boundary ACCEPTED and CANCELLED may share a timestamp.
  // Break such ties by the domain's progression, with cancellation last.
  const rank = (value: OrderStatus) => value === 'CANCELLED' ? ORDER_PROGRESSION.length : ORDER_PROGRESSION.indexOf(value);
  const timeline = [...events.values()].sort((a, b) => a.at.getTime() - b.at.getTime() || rank(a.status) - rank(b.status));
  const progress = deriveOrderProgress({ placedAt: order.placedAt, persistedStatus: status, now, simSpeed });
  return {
    id: order.id, restaurantId: order.restaurantId, restaurantName: sanitizeCatalogText(rows[0].restaurantName), status, total: order.total,
    address: order.address, promisedEta: order.promisedEta, placedAt: order.placedAt,
    etaRemainingMinutes: progress.etaRemainingMinutes, items: [...items.values()], timeline,
  };
}

export async function getOrder(userId: string, orderId: string, now = new Date(), simSpeedOverride?: number) {
  const id = orderIdInput.parse(orderId);
  const simSpeed = simSpeedOverride ?? parseSimSpeed();
  await advanceOwnedOrder(userId, id, now, simSpeed);
  return orderView(userId, id, now, simSpeed);
}

export async function listOrders(userId: string, now = new Date()) {
  const rows = await getDb().select({
    order: orders, restaurantName: restaurants.name,
    itemCount: sql<number>`(select coalesce(sum(${orderItems.quantity}), 0)
      from ${orderItems} where ${orderItems.orderId} = ${orders.id})`.mapWith(Number),
  }).from(orders)
    .innerJoin(restaurants, eq(restaurants.id, orders.restaurantId))
    .where(eq(orders.userId, userId)).orderBy(desc(orders.placedAt), desc(orders.id)).limit(30);
  const result = [];
  const simSpeed = parseSimSpeed();
  for (const row of rows) {
    let order = { ...row.order, status: statusInput.parse(row.order.status) };
    const progress = deriveOrderProgress({ placedAt: order.placedAt, persistedStatus: order.status, now, simSpeed });
    if (progress.missedEvents.length) {
      order = await persistTransition(userId, order, progress.status, progress.missedEvents)
        ? { ...order, status: progress.status }
        : await advanceOwnedOrder(userId, order.id, now, simSpeed);
    }
    const terminal = order.status === 'DELIVERED' || order.status === 'CANCELLED';
    const minutesElapsed = (now.getTime() - order.placedAt.getTime()) / 60_000;
    result.push({
      id: order.id, restaurantId: order.restaurantId, restaurantName: sanitizeCatalogText(row.restaurantName),
      status: order.status, total: order.total, promisedEta: order.promisedEta,
      etaRemainingMinutes: terminal ? 0 : Math.max(0, Math.ceil(order.promisedEta - Math.max(0, minutesElapsed * simSpeed))),
      placedAt: order.placedAt, itemCount: row.itemCount,
    });
  }
  return { orders: result };
}

export async function cancelOrder(userId: string, orderId: string, now = new Date(), simSpeedOverride?: number) {
  const id = orderIdInput.parse(orderId);
  const simSpeed = simSpeedOverride ?? parseSimSpeed();
  for (let attempt = 0; attempt < 5; attempt++) {
    // Persist overdue progress before deciding whether cancellation is legal.
    const order = await advanceOwnedOrder(userId, id, now, simSpeed);
    if (!canCancelOrder(order.status)) throw new OrderNotCancellableError(order.status);
    if (await persistTransition(userId, order, 'CANCELLED', [{ status: 'CANCELLED', at: now }])) {
      const [view] = await Promise.all([orderView(userId, id, now, simSpeed), updateTasteMemory(userId)]);
      return view;
    }
  }
  throw new OrderConcurrencyError();
}

async function updateTasteMemory(userId: string) {
  // A derived snapshot can be rebuilt on read if its refresh fails after the commerce commit.
  await refreshTasteProfile(userId).catch(() => console.warn('Could not refresh order taste profile.'));
}

/** Shared REST auth; MCP callers use the same services with their verified user ID. */
export async function getOrderRequestUser(request: Request, mutation = false): Promise<string | null> {
  const bearer = await authenticateBearerToken(request);
  if (bearer) return bearer.userId;
  const session = await getSessionUser(request);
  if (!session) return null;
  if (mutation) assertSameOrigin(request);
  return session.userId;
}

export function orderErrorResponse(error: unknown): Response {
  if (error instanceof ConfirmationError || error instanceof PreviewError) return Response.json({ error: { reasonCode: error.reasonCode, message: error.message } }, { status: error.httpStatus });
  if (error instanceof GuardrailError) return Response.json({ error: { reasonCode: error.reasonCode, message: error.message, details: error.details } }, { status: 422 });
  if (error instanceof ProfileNotFoundError) return Response.json({ error: error.message }, { status: 404 });
  if (error instanceof NotFoundError) return Response.json({ error: error.message }, { status: 404 });
  if (error instanceof OrderNotCancellableError) {
    return Response.json({ error: { reasonCode: error.reasonCode, message: error.message, status: error.status } }, { status: 409 });
  }
  if (error instanceof OrderConcurrencyError) return Response.json({ error: error.message }, { status: 409 });
  const response = authErrorResponse(error);
  return response.status === 500 ? Response.json({ error: 'Order unavailable' }, { status: 500 }) : response;
}

type ProfileSnapshot = Pick<typeof profiles.$inferSelect, 'diet' | 'allergens' | 'lat' | 'lng' | 'defaultBudget' | 'city' | 'address'>;

export interface OrderSnapshot {
  userId: string; restaurantId: string; cartVersion: number; address: string;
  budgetCap: number; total: number;
  profile: ProfileSnapshot;
  excludedAllergens: string[];
  maxEtaMinutes: number | null;
  items: ReadonlyArray<{ dishId: string; quantity: number; unitPrice: number }>;
}
export function hashOrderSnapshot(snapshot: OrderSnapshot): string {
  const { diet, allergens, lat, lng, defaultBudget, city, address } = snapshot.profile;
  const canonical = {
    userId: snapshot.userId, restaurantId: snapshot.restaurantId, cartVersion: snapshot.cartVersion,
    address: snapshot.address, budgetCap: snapshot.budgetCap, total: snapshot.total,
    profile: { diet, allergens: [...allergens].sort(), lat, lng, defaultBudget, city, address },
    excludedAllergens: [...snapshot.excludedAllergens].sort(), maxEtaMinutes: snapshot.maxEtaMinutes,
    items: snapshot.items.map(({ dishId, quantity, unitPrice }) => ({ dishId, quantity, unitPrice }))
      .sort((a, b) => a.dishId < b.dishId ? -1 : a.dishId > b.dishId ? 1 : 0),
  };
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}
export class ConfirmationError extends Error {
  readonly httpStatus: number;
  constructor(readonly reasonCode: 'CONFIRMATION_INVALID' | 'CONFIRMATION_EXPIRED' | 'CONFIRMATION_STALE') {
    super(reasonCode === 'CONFIRMATION_INVALID' ? 'Invalid confirmation' : reasonCode === 'CONFIRMATION_EXPIRED' ? 'Confirmation expired. Preview the cart again.' : 'Cart or preview changed. Preview the cart again.');
    this.httpStatus = reasonCode === 'CONFIRMATION_INVALID' ? 400 : 409;
  }
}
class PreviewError extends Error {
  readonly httpStatus = 400;
  constructor(readonly reasonCode: string, message: string) { super(message); }
}
export class GuardrailError extends Error {
  constructor(readonly reasonCode: GuardrailReasonCode | 'SPEND_LIMIT_EXCEEDED', message: string, readonly details?: Record<string, unknown>) { super(message); }
}
export const previewInput = z.strictObject({ address: z.string().trim().max(200).optional(), maxEtaMinutes: z.number().int().positive().max(2147483647).optional() });
export const restPlacementInput = z.strictObject({ confirmationId: z.unknown().optional(), highValueAck: z.boolean().optional() });
const placementInput = restPlacementInput.extend({ tokenSpendLimit: z.number().int().min(0).max(2147483647).nullable().optional() });

async function checkoutState(userId: string) {
  const rows = await getDb().select({ profile: profiles, cart: carts, restaurant: restaurants, item: cartItems, dish: dishes })
    .from(profiles).leftJoin(carts, eq(carts.userId, profiles.userId))
    .leftJoin(restaurants, eq(restaurants.id, carts.restaurantId))
    .leftJoin(cartItems, eq(cartItems.cartId, carts.id)).leftJoin(dishes, eq(dishes.id, cartItems.dishId))
    .where(eq(profiles.userId, userId)).orderBy(asc(dishes.id));
  if (!rows.length) throw new ProfileNotFoundError();
  const first = rows[0];
  if (!first.cart || !first.restaurant || !rows.some((row) => row.item && row.dish)) throw new PreviewError('EMPTY_CART', 'The cart is empty.');
  const entries = rows.flatMap((row) => row.item && row.dish ? [{ item: row.item, dish: row.dish }] : []);
  return { profile: first.profile, cart: first.cart, restaurant: first.restaurant, entries };
}
type CheckoutState = Awaited<ReturnType<typeof checkoutState>>;
function checkoutValues(state: CheckoutState, userId: string, address: string) {
  const items = state.entries.map(({ item, dish }) => ({ dishId: dish.id, name: sanitizeCatalogText(dish.name), quantity: item.quantity, unitPrice: dish.price, subtotal: dish.price * item.quantity, prepMinutes: dish.prepMinutes }));
  const total = items.reduce((sum, item) => sum + item.subtotal, 0);
  const budgetCap = state.cart.budgetCap ?? state.profile.defaultBudget;
  const { diet, allergens, lat, lng, defaultBudget, city, address: profileAddress } = state.profile;
  const profile = { diet, allergens, lat, lng, defaultBudget, city, address: profileAddress };
  const hash = hashOrderSnapshot({
    userId, restaurantId: state.restaurant.id, cartVersion: state.cart.version, address, budgetCap, total, items, profile,
    excludedAllergens: state.cart.excludedAllergens, maxEtaMinutes: state.cart.maxEtaMinutes,
  });
  return { items, total, budgetCap, profile, hash };
}
function deliveryPoint(state: CheckoutState) {
  if (state.profile.lat !== null && state.profile.lng !== null) return { lat: state.profile.lat, lng: state.profile.lng };
  const city = cityInput.safeParse(state.profile.city);
  if (!city.success) throw new PreviewError('DELIVERY_LOCATION_REQUIRED', 'Set a delivery city or coordinates in your profile.');
  return cityCentres[city.data];
}
function checkCheckout(state: CheckoutState, values: ReturnType<typeof checkoutValues>, requestedEta?: number | null, enforce = false, ack = false) {
  const etaMinutes = calculateEtaMinutes({ prepMinutes: cartPrepMinutes(values.items.map((item) => item.prepMinutes)), from: { lat: state.restaurant.lat, lng: state.restaurant.lng }, to: deliveryPoint(state) }).etaMinutes;
  const maxEtaMinutes = tightenEtaLimit(state.cart.maxEtaMinutes, requestedEta);
  const restaurantOpen = isRestaurantOpen(state.restaurant.isOpen);
  let requiresHighValueAck = false;
  for (const { item, dish } of state.entries) {
    const veg = z.enum(['veg', 'egg', 'nonveg']).safeParse(dish.vegType);
    const result = checkDishGuardrails({
      user: { diet: dietInput.parse(state.profile.diet), allergens: state.profile.allergens, defaultBudget: state.profile.defaultBudget },
      userCity: state.profile.city, restaurantCity: state.restaurant.city,
      constraints: { budgetCap: values.budgetCap, maxEtaMinutes, extraAllergens: state.cart.excludedAllergens, highValueAcknowledged: ack },
      cart: { restaurantId: state.cart.restaurantId, currentTotal: values.total, currentItemSubtotal: dish.price * item.quantity },
      dish: { id: dish.id, restaurantId: dish.restaurantId, price: dish.price, vegType: veg.success ? veg.data : null, jainFriendly: dish.jainFriendly, allergens: dish.allergens },
      quantity: item.quantity, restaurantOpen, etaMinutes, enforceHighValueAck: enforce,
    });
    if (!result.allowed) throw new GuardrailError(result.reasonCode, result.message, result.details);
    requiresHighValueAck ||= result.requiresHighValueAck;
  }
  return { etaMinutes, maxEtaMinutes, requiresHighValueAck };
}

export async function previewOrder(userId: string, input: unknown = {}, now = new Date()) {
  const parsed = previewInput.parse(input);
  const state = await checkoutState(userId);
  const city = cityInput.safeParse(state.profile.city);
  const address = parsed.address || state.profile.address?.trim() || (city.success ? `${city.data} City Centre` : '');
  if (!address) throw new PreviewError('DELIVERY_ADDRESS_REQUIRED', 'Set a delivery address or city.');
  const values = checkoutValues(state, userId, address);
  const checked = checkCheckout(state, values, parsed.maxEtaMinutes);
  const confirmationId = randomUUID(); const expiresAt = new Date(now.getTime() + 600000);
  await getDb().insert(confirmations).values({ id: confirmationId, userId, cartId: state.cart.id, cartVersion: state.cart.version, snapshotHash: values.hash, total: values.total, expiresAt, address, maxEtaMinutes: checked.maxEtaMinutes });
  const budgetWarning = budgetCapWarning(state.cart.budgetCap, state.profile.defaultBudget);
  const hoursWarning = getHoursWarning(state.restaurant.isOpen, state.restaurant.openHours, now);
  return {
    confirmationId, expiresAt,
    restaurant: { id: state.restaurant.id, name: sanitizeCatalogText(state.restaurant.name), cuisine: sanitizeCatalogText(state.restaurant.cuisine) },
    items: values.items, total: values.total, etaMinutes: checked.etaMinutes, address,
    safetyReceipt: { dietChecked: state.profile.diet, allergensChecked: normalizeAllergens([...state.profile.allergens, ...state.cart.excludedAllergens]), budgetCap: values.budgetCap, total: values.total, restaurantOpen: true,
      warnings: [budgetWarning, hoursWarning].filter((warning) => warning !== null),
      disclaimer: 'Allergen checks rely on restaurant-provided dataset data. Confirm severe allergies with the restaurant.' },
    requiresHighValueAck: checked.requiresHighValueAck,
  };
}

async function ownedConfirmation(userId: string, id: string) {
  const [confirmation] = await getDb().select().from(confirmations).where(and(eq(confirmations.id, id), eq(confirmations.userId, userId))).limit(1);
  if (!confirmation) throw new ConfirmationError('CONFIRMATION_INVALID');
  return confirmation;
}
async function existingPlacement(userId: string, orderId: string, now: Date) {
  const order = await getOrder(userId, orderId, now);
  return { orderId: order.id, status: order.status, total: order.total, promisedEta: order.promisedEta, address: order.address, placedAt: order.placedAt, idempotent: true };
}

export async function placeOrder(userId: string, input: unknown, now = new Date()) {
  const parsed = placementInput.parse(input ?? {});
  const id = z.uuid().safeParse(parsed.confirmationId);
  if (!id.success) throw new ConfirmationError('CONFIRMATION_INVALID');
  for (let attempt = 0; attempt < 5; attempt++) {
    const confirmation = await ownedConfirmation(userId, id.data);
    if (confirmation.usedAt && confirmation.orderId) return existingPlacement(userId, confirmation.orderId, now);
    if (confirmation.expiresAt.getTime() <= now.getTime()) throw new ConfirmationError('CONFIRMATION_EXPIRED');
    if (confirmation.usedAt || !confirmation.address) throw new ConfirmationError('CONFIRMATION_STALE');
    let state: CheckoutState;
    try { state = await checkoutState(userId); } catch (error) {
      // A concurrent winner may already have cleared this cart.
      const latest = await ownedConfirmation(userId, id.data);
      if (latest.usedAt && latest.orderId) return existingPlacement(userId, latest.orderId, now);
      if (error instanceof PreviewError && error.reasonCode === 'EMPTY_CART') throw new ConfirmationError('CONFIRMATION_STALE');
      throw error;
    }
    const values = checkoutValues(state, userId, confirmation.address);
    if (state.cart.id !== confirmation.cartId || state.cart.version !== confirmation.cartVersion || values.hash !== confirmation.snapshotHash || values.total !== confirmation.total) {
      const latest = await ownedConfirmation(userId, id.data);
      if (latest.usedAt && latest.orderId) return existingPlacement(userId, latest.orderId, now);
      throw new ConfirmationError('CONFIRMATION_STALE');
    }
    if (parsed.tokenSpendLimit != null && values.total > parsed.tokenSpendLimit) throw new GuardrailError('SPEND_LIMIT_EXCEEDED', 'Order exceeds this token’s spend limit.', { total: values.total, limit: parsed.tokenSpendLimit });
    const checked = checkCheckout(state, values, confirmation.maxEtaMinutes, true, parsed.highValueAck === true);
    const orderId = randomUUID();
    const restaurantSnapshot = { id: state.restaurant.id, is_open: state.restaurant.isOpen, lat: state.restaurant.lat, lng: state.restaurant.lng, city: state.restaurant.city };
    const itemSnapshot = state.entries.map(({ item, dish }) => ({ dish_id: dish.id, quantity: item.quantity, unit_price: dish.price, name: dish.name, restaurant_id: dish.restaurantId, veg_type: dish.vegType, jain_friendly: dish.jainFriendly, allergens: dish.allergens, prep_minutes: dish.prepMinutes }));
    // Lock and compare the exact facts checked above, then claim, insert and clear
    // in ONE statement. No JS transaction callback is needed for Neon HTTP.
    const result = await getDb().execute(sql`
      WITH candidate AS MATERIALIZED (
        SELECT * FROM ${confirmations} WHERE id=${id.data} AND user_id=${userId} AND used_at IS NULL FOR UPDATE
      ), cart_lock AS MATERIALIZED (
        SELECT c.* FROM ${carts} c JOIN candidate f ON c.id=f.cart_id WHERE c.user_id=${userId} FOR UPDATE OF c
      ), profile_lock AS MATERIALIZED (
        SELECT p.* FROM ${profiles} p CROSS JOIN cart_lock WHERE p.user_id=${userId} FOR SHARE OF p
      ), restaurant_lock AS MATERIALIZED (
        SELECT r.* FROM ${restaurants} r JOIN cart_lock c ON r.id=c.restaurant_id CROSS JOIN profile_lock FOR SHARE OF r
      ), dish_lock AS MATERIALIZED (
        SELECT d.id AS dish_id, ci.quantity, d.price AS unit_price, d.name, d.restaurant_id, d.veg_type, d.jain_friendly, d.allergens, d.prep_minutes
        FROM ${cartItems} ci JOIN cart_lock c ON ci.cart_id=c.id JOIN ${dishes} d ON d.id=ci.dish_id CROSS JOIN restaurant_lock ORDER BY d.id FOR SHARE OF ci,d
      ), valid AS (
        SELECT f.id FROM candidate f JOIN cart_lock c ON c.id=f.cart_id CROSS JOIN profile_lock p CROSS JOIN restaurant_lock r
        WHERE f.expires_at>${now.toISOString()}::timestamptz AND f.snapshot_hash=${values.hash} AND f.total=${values.total}
          AND f.address=${confirmation.address} AND f.max_eta_minutes IS NOT DISTINCT FROM ${confirmation.maxEtaMinutes}::integer
          AND c.version=${state.cart.version} AND f.cart_version=c.version AND c.restaurant_id=${state.restaurant.id}
          AND c.budget_cap IS NOT DISTINCT FROM ${state.cart.budgetCap}::integer
          AND to_jsonb(c.excluded_allergens)=${JSON.stringify(state.cart.excludedAllergens)}::jsonb
          AND c.max_eta_minutes IS NOT DISTINCT FROM ${state.cart.maxEtaMinutes}::integer
          AND jsonb_build_object('diet',p.diet,'allergens',p.allergens,'defaultBudget',p.default_budget,'lat',p.lat,'lng',p.lng,'city',p.city,'address',p.address)=${JSON.stringify(values.profile)}::jsonb
          AND jsonb_build_object('id',r.id,'is_open',r.is_open,'lat',r.lat,'lng',r.lng,'city',r.city)=${JSON.stringify(restaurantSnapshot)}::jsonb
          AND (SELECT jsonb_agg(to_jsonb(dish_lock) ORDER BY dish_id) FROM dish_lock)=${JSON.stringify(itemSnapshot)}::jsonb
      ), claimed AS (
        UPDATE ${confirmations} SET used_at=${now.toISOString()}::timestamptz, order_id=${orderId}::uuid
        WHERE id IN (SELECT id FROM valid) AND used_at IS NULL RETURNING id,cart_id
      ), placed AS (
        INSERT INTO ${orders} (id,user_id,restaurant_id,status,total,address,promised_eta,placed_at)
        SELECT ${orderId}::uuid,${userId}::uuid,${state.restaurant.id},'PLACED',${values.total},${confirmation.address},${checked.etaMinutes},${now.toISOString()}::timestamptz FROM claimed RETURNING id
      ), copied AS (
        INSERT INTO ${orderItems} (id,order_id,dish_id,name,unit_price,quantity)
        SELECT incoming.id,placed.id,incoming.dish_id,incoming.name,incoming.unit_price,incoming.quantity FROM placed CROSS JOIN
        (VALUES ${sql.join(values.items.map((item) => sql`(${randomUUID()}::uuid,${item.dishId}::text,${item.name}::text,${item.unitPrice}::integer,${item.quantity}::integer)`), sql`,`)}) incoming(id,dish_id,name,unit_price,quantity) RETURNING id
      ), initial_event AS (
        INSERT INTO ${orderEvents} (id,order_id,status,at) SELECT ${randomUUID()}::uuid,id,'PLACED',${now.toISOString()}::timestamptz FROM placed RETURNING id
      ), emptied AS (
        DELETE FROM ${cartItems} WHERE cart_id IN (SELECT cart_id FROM claimed) RETURNING id
      ), reset AS (
        UPDATE ${carts} SET restaurant_id=NULL,budget_cap=NULL,excluded_allergens='{}'::text[],max_eta_minutes=NULL,
          version=version+1,updated_at=${now.toISOString()}::timestamp
        WHERE id IN (SELECT cart_id FROM claimed) AND user_id=${userId} RETURNING id
      ), closed_groups AS (
        UPDATE ${groupSessions} SET closed_at=now()
        WHERE cart_id IN (SELECT id FROM reset) AND closed_at IS NULL RETURNING id
      ) SELECT id FROM placed`);
    if (result.rows.length) {
      await updateTasteMemory(userId);
      return { orderId, status: 'PLACED' as OrderStatus, total: values.total, promisedEta: checked.etaMinutes, address: confirmation.address, placedAt: now, idempotent: false };
    }
  }
  const latest = await ownedConfirmation(userId, id.data);
  if (latest.usedAt && latest.orderId) return existingPlacement(userId, latest.orderId, now);
  throw new ConfirmationError('CONFIRMATION_STALE');
}

export async function getPlacementRequestContext(request: Request) {
  const bearer = await authenticateBearerToken(request);
  if (bearer) return { userId: bearer.userId, tokenSpendLimit: bearer.spendLimit };
  const session = await getSessionUser(request);
  if (!session) return null;
  assertSameOrigin(request);
  return { userId: session.userId, tokenSpendLimit: null };
}
