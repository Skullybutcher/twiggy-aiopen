import { randomUUID } from 'node:crypto';
import { and, asc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { getDb } from '@/db';
import { orderEvents, orderItems, orders } from '@/db/schema';
import { canCancelOrder, deriveOrderProgress, ORDER_PROGRESSION } from '@/domain/lifecycle';
import type { OrderStatus } from '@/domain/lifecycle';
import { sanitizeCatalogText } from '@/domain/guardrails';
import { assertSameOrigin, authErrorResponse, getSessionUser } from '@/services/auth';
import { authenticateBearerToken } from '@/services/tokens';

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
  const rows = await getDb().select({ order: orders, item: orderItems, event: orderEvents }).from(orders)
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
    id: order.id, restaurantId: order.restaurantId, status, total: order.total,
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

export async function cancelOrder(userId: string, orderId: string, now = new Date(), simSpeedOverride?: number) {
  const id = orderIdInput.parse(orderId);
  const simSpeed = simSpeedOverride ?? parseSimSpeed();
  for (let attempt = 0; attempt < 5; attempt++) {
    // Persist overdue progress before deciding whether cancellation is legal.
    const order = await advanceOwnedOrder(userId, id, now, simSpeed);
    if (!canCancelOrder(order.status)) throw new OrderNotCancellableError(order.status);
    if (await persistTransition(userId, order, 'CANCELLED', [{ status: 'CANCELLED', at: now }])) {
      return orderView(userId, id, now, simSpeed);
    }
  }
  throw new OrderConcurrencyError();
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
  if (error instanceof NotFoundError) return Response.json({ error: error.message }, { status: 404 });
  if (error instanceof OrderNotCancellableError) {
    return Response.json({ error: { reasonCode: error.reasonCode, message: error.message, status: error.status } }, { status: 409 });
  }
  if (error instanceof OrderConcurrencyError) return Response.json({ error: error.message }, { status: 409 });
  const response = authErrorResponse(error);
  return response.status === 500 ? Response.json({ error: 'Order unavailable' }, { status: 500 }) : response;
}
