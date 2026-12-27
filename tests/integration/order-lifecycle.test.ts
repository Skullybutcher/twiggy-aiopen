import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { loadEnvFile } from 'node:process';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { asc, eq, inArray } from 'drizzle-orm';
import { getDb } from '@/db';
import { orderEvents, orderItems, orders, users } from '@/db/schema';
import { signup } from '@/services/auth';
import { createApiToken } from '@/services/tokens';
import { cancelOrder, getOrder, listOrders, OrderNotCancellableError, parseSimSpeed } from '@/services/orders';
import { GET } from '@/app/api/orders/[id]/route';
import { GET as list } from '@/app/api/orders/route';
import { GET as events } from '@/app/api/orders/[id]/events/route';
import { POST } from '@/app/api/orders/[id]/cancel/route';

if (!process.env.DATABASE_URL) {
  const path = ['.env.local', '.env'].find((file) => existsSync(file));
  if (path) loadEnvFile(path);
}
const base = new Date('2026-12-21T07:00:00Z');
const at = (seconds: number) => new Date(base.getTime() + seconds * 1000);
const emails = [`orders-${randomUUID()}@example.com`, `orders-${randomUUID()}@example.com`];
const createdOrderIds: string[] = [];
let a: Awaited<ReturnType<typeof signup>>;
let b: Awaited<ReturnType<typeof signup>>;
let bearerA = '';
let orderA = '';
let orderB = '';

async function makeOrder(userId = a.user.id) {
  const id = randomUUID(); createdOrderIds.push(id);
  const db = getDb();
  await db.batch([
    db.insert(orders).values({ id, userId, restaurantId: 'R001', status: 'PLACED', total: 343, address: 'Integration test address', promisedEta: 10, placedAt: base }),
    db.insert(orderItems).values({ orderId: id, dishId: 'D0001', name: 'Test\u0001  Dosa', unitPrice: 343, quantity: 1 }),
    db.insert(orderEvents).values({ orderId: id, status: 'PLACED', at: base }),
  ]);
  return id;
}
function request(id: string, method: string, auth: 'bearer' | 'session' | 'none' = 'bearer', origin?: string) {
  return new Request(`http://localhost:3000/api/orders/${id}${method === 'POST' ? '/cancel' : ''}`, {
    method, headers: {
      ...(auth === 'bearer' ? { authorization: `Bearer ${bearerA}` } : auth === 'session' ? { cookie: `twiggy_session=${a.sessionToken}` } : {}),
      ...(origin ? { origin } : {}),
    },
  });
}
function context(id: string) { return { params: Promise.resolve({ id }) }; }

// Fixture setup and cleanup are deliberately direct DB writes: placement is not implemented yet.
describe('owned order reads and lifecycle cancellation with Neon', () => {
  it('uses the stored order and promised ETA without writing unchanged transitions', async () => {
    const db = getDb();
    const execute = vi.spyOn(db, 'execute');
    const update = vi.spyOn(db, 'update');
    try {
      const result = await listOrders(a.user.id, at(30));
      expect(result.orders).toContainEqual(expect.objectContaining({
        id: orderA, status: 'PLACED', itemCount: 1, etaRemainingMinutes: 10,
      }));
      expect(execute).not.toHaveBeenCalled();
      expect(update).not.toHaveBeenCalled();
    } finally {
      execute.mockRestore();
      update.mockRestore();
    }
  }, 30000);

  it('scopes listing and event streams to the authenticated owner', async () => {
    expect((await list(request('', 'GET', 'none'))).status).toBe(401);
    expect((await events(request(orderA, 'GET', 'none'), context(orderA))).status).toBe(401);
    expect((await events(request(orderB, 'GET'), context(orderB))).status).toBe(404);
    expect((await events(request('invalid', 'GET'), context('invalid'))).status).toBe(400);
    const response = await list(request('', 'GET', 'session'));
    const body = await response.json();
    expect(body.orders.map((order: { id: string }) => order.id)).toContain(orderA);
    expect(body.orders.map((order: { id: string }) => order.id)).not.toContain(orderB);
    const stream = await events(request(orderA, 'GET'), context(orderA));
    expect(stream.headers.get('content-type')).toContain('text/event-stream');
    const reader = stream.body!.getReader();
    try {
      const chunk = new TextDecoder().decode((await reader.read()).value);
      expect(chunk).toContain('event: order');
      expect(JSON.parse(chunk.split('data: ')[1])).toMatchObject({ id: orderA, status: 'PLACED', canCancel: true });
    } finally { await reader.cancel(); }
  }, 30000);
  it('sends a compact owner snapshot and closes on abort or a terminal state', async () => {
    const id = await makeOrder();
    const abort = new AbortController();
    const tracker = (orderId: string, auth: 'session' | 'none' = 'session') => events(new Request(
      `http://localhost/api/orders/${orderId}/events?format=tracker`,
      { headers: request(orderId, 'GET', auth).headers, signal: abort.signal },
    ), context(orderId));
    expect((await tracker(id, 'none')).status).toBe(401);
    expect((await tracker(orderB)).status).toBe(404);
    const response = await tracker(id);
    expect(response.headers.get('content-type')).toBe('text/event-stream; charset=utf-8');
    expect(response.headers.get('x-accel-buffering')).toBe('no');
    const reader = response.body!.getReader();
    const frame = new TextDecoder().decode((await reader.read()).value);
    expect(frame).toContain('event: order_status');
    expect(JSON.parse(frame.split('data: ')[1])).toMatchObject({
      orderId: id, status: 'PLACED', restaurantName: 'Chaat Hub 1', total: 343,
      updatedAt: base.toISOString(), eta: 20, itemsSummary: '1 × Test Dosa',
    });
    abort.abort();
    expect((await reader.read()).done).toBe(true);
    await cancelOrder(a.user.id, id, base);
    const closed = await events(request(id, 'GET', 'session'), context(id));
    expect(await closed.text()).toContain('"status":"CANCELLED"');
  }, 30000);
  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(base); vi.stubEnv('SIM_SPEED', '1');
    a = await signup(emails[0], 'order-integration-password'); b = await signup(emails[1], 'order-integration-password');
    bearerA = (await createApiToken(a.user.id, { label: 'orders-a' })).token;
    orderA = await makeOrder(); orderB = await makeOrder(b.user.id);
  }, 30000);
  afterAll(async () => {
    try {
      if (createdOrderIds.length) await getDb().delete(orders).where(inArray(orders.id, createdOrderIds));
      await getDb().delete(users).where(inArray(users.email, emails));
      if (createdOrderIds.length) {
        expect(await getDb().select({ id: orderEvents.id }).from(orderEvents).where(inArray(orderEvents.orderId, createdOrderIds))).toHaveLength(0);
        expect(await getDb().select({ id: orderItems.id }).from(orderItems).where(inArray(orderItems.orderId, createdOrderIds))).toHaveLength(0);
      }
      expect(await getDb().select({ id: users.id }).from(users).where(inArray(users.email, emails))).toHaveLength(0);
    } finally { vi.useRealTimers(); vi.unstubAllEnvs(); }
  }, 30000);

  it('requires auth, accepts bearer/session, and validates UUIDs', async () => {
    expect((await GET(request(orderA, 'GET', 'none'), context(orderA))).status).toBe(401);
    expect((await POST(request(orderA, 'POST', 'none'), context(orderA))).status).toBe(401);
    for (const auth of ['bearer', 'session'] as const) expect((await GET(request(orderA, 'GET', auth), context(orderA))).status).toBe(200);
    for (const id of ['bad-id', '123', '']) {
      expect((await GET(request(id, 'GET'), context(id))).status).toBe(400);
      expect((await POST(request(id, 'POST'), context(id))).status).toBe(400);
    }
  }, 30000);

  it('returns identical 404 responses for unknown and other-user orders without changing them', async () => {
    const unknown = randomUUID();
    vi.setSystemTime(at(600));
    try {
      const foreignGet = await GET(request(orderB, 'GET'), context(orderB));
      const unknownGet = await GET(request(unknown, 'GET'), context(unknown));
      expect(foreignGet.status).toBe(404); expect(unknownGet.status).toBe(404);
      expect(await foreignGet.json()).toEqual(await unknownGet.json());
      expect((await POST(request(orderB, 'POST'), context(orderB))).status).toBe(404);
      const [row] = await getDb().select().from(orders).where(eq(orders.id, orderB)); expect(row.status).toBe('PLACED');
      expect(await getDb().select().from(orderEvents).where(eq(orderEvents.orderId, orderB))).toHaveLength(1);
    } finally { vi.setSystemTime(base); }
  }, 30000);

  it('advances through the full progression and persists each event exactly once', async () => {
    const id = await makeOrder();
    const stages = [['PLACED', 0], ['ACCEPTED', 60], ['PREPARING', 180], ['OUT_FOR_DELIVERY', 600], ['DELIVERED', 1200]] as const;
    for (const [index, [status, seconds]] of stages.entries()) {
      const result = await getOrder(a.user.id, id, at(seconds), 1);
      expect(result).toMatchObject({ id, restaurantId: 'R001', status, total: 343, address: 'Integration test address', promisedEta: 10, placedAt: base });
      expect(result.items).toHaveLength(1); expect(result.items[0]).toMatchObject({ dishId: 'D0001', name: 'Test Dosa', unitPrice: 343, quantity: 1 });
      expect(result.etaRemainingMinutes).toBe(Math.ceil((1200 - seconds) / 60));
      expect(result.timeline.map((event) => ({ status: event.status, at: event.at }))).toEqual(stages.slice(0, index + 1).map(([eventStatus, elapsed]) => ({ status: eventStatus, at: at(elapsed) })));
      expect((await getDb().select().from(orders).where(eq(orders.id, id)))[0].status).toBe(status);
    }
    await getOrder(a.user.id, id, at(86400), 1);
    expect(await getDb().select().from(orderEvents).where(eq(orderEvents.orderId, id))).toHaveLength(5);
  }, 60000);

  it('persists exact missed-event timestamps under compressed simulation', async () => {
    const id = await makeOrder();
    const result = await getOrder(a.user.id, id, at(10), 60);
    expect(result.status).toBe('OUT_FOR_DELIVERY');
    expect(result.timeline.map((event) => ({ status: event.status, at: event.at }))).toEqual([
      { status: 'PLACED', at: base }, { status: 'ACCEPTED', at: at(1) },
      { status: 'PREPARING', at: at(3) }, { status: 'OUT_FOR_DELIVERY', at: at(10) },
    ]);
    expect(result.etaRemainingMinutes).toBe(1);
  }, 30000);

  for (const [status, seconds] of [['PLACED', 0], ['ACCEPTED', 60]] as const) {
    it(`cancels in ${status} and never revives the order`, async () => {
      const id = await makeOrder();
      const result = await cancelOrder(a.user.id, id, at(seconds), 1);
      expect(result.status).toBe('CANCELLED'); expect(result.etaRemainingMinutes).toBe(0);
      expect(result.timeline.map((event) => event.status)).toEqual(status === 'PLACED' ? ['PLACED', 'CANCELLED'] : ['PLACED', 'ACCEPTED', 'CANCELLED']);
      expect(result.timeline[result.timeline.length - 1].at).toEqual(at(seconds));
      expect((await getOrder(a.user.id, id, at(86400), 1)).timeline).toEqual(result.timeline);
      await expect(cancelOrder(a.user.id, id, at(86400), 1)).rejects.toBeInstanceOf(OrderNotCancellableError);
    }, 30000);
  }

  it('refuses late cancellation with 409 even when persisted status was PLACED', async () => {
    const id = await makeOrder(); vi.setSystemTime(at(180));
    try {
      const response = await POST(request(id, 'POST'), context(id));
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({ error: { reasonCode: 'ORDER_NOT_CANCELLABLE', message: 'Order can only be cancelled while PLACED or ACCEPTED', status: 'PREPARING' } });
      const [persisted] = await getDb().select().from(orders).where(eq(orders.id, id)); expect(persisted.status).toBe('PREPARING');
      const events = await getDb().select().from(orderEvents).where(eq(orderEvents.orderId, id)).orderBy(asc(orderEvents.at));
      expect(events.map((event) => event.status)).toEqual(['PLACED', 'ACCEPTED', 'PREPARING']);
    } finally { vi.setSystemTime(base); }
  }, 30000);

  it('uses valid SIM_SPEED values and safely falls back for invalid configuration', async () => {
    for (const raw of [undefined, '', 'bad', '0', '-1', 'Infinity', 'NaN']) expect(parseSimSpeed(raw)).toBe(1);
    expect(parseSimSpeed('60')).toBe(60); expect(parseSimSpeed(' 0.5 ')).toBe(0.5);
    const id = await makeOrder(); vi.stubEnv('SIM_SPEED', '60'); vi.setSystemTime(at(3));
    try {
      const response = await GET(request(id, 'GET'), context(id)); expect(response.status).toBe(200);
      expect((await response.json()).status).toBe('PREPARING');
    } finally { vi.stubEnv('SIM_SPEED', '1'); vi.setSystemTime(base); }
  }, 30000);

  it('checks cookie origins while allowing external bearer cancellation', async () => {
    const id = await makeOrder();
    const blocked = await POST(request(id, 'POST', 'session', 'https://external.example'), context(id)); expect(blocked.status).toBe(403);
    expect((await getOrder(a.user.id, id, base, 1)).status).toBe('PLACED');
    const accepted = await POST(request(id, 'POST', 'bearer', 'https://external.example'), context(id)); expect(accepted.status).toBe(200);
    expect((await accepted.json()).status).toBe('CANCELLED');
    const sessionId = await makeOrder();
    expect((await POST(request(sessionId, 'POST', 'session', 'http://localhost:3000'), context(sessionId))).status).toBe(200);
  }, 30000);

  it('does not duplicate lifecycle events during concurrent reads', async () => {
    const id = await makeOrder();
    const results = await Promise.all([getOrder(a.user.id, id, at(600), 1), getOrder(a.user.id, id, at(600), 1)]);
    expect(results.every((result) => result.status === 'OUT_FOR_DELIVERY')).toBe(true);
    const events = await getDb().select().from(orderEvents).where(eq(orderEvents.orderId, id)); expect(events).toHaveLength(4);
    expect(new Set(events.map((event) => event.status)).size).toBe(4);
  }, 30000);

  it('appends only one cancellation event under concurrent cancellation', async () => {
    const id = await makeOrder();
    const results = await Promise.allSettled([cancelOrder(a.user.id, id, base, 1), cancelOrder(a.user.id, id, base, 1)]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const events = await getDb().select().from(orderEvents).where(eq(orderEvents.orderId, id));
    expect(events.map((event) => event.status).sort()).toEqual(['CANCELLED', 'PLACED']);
    expect((await getOrder(a.user.id, id, at(86400), 1)).status).toBe('CANCELLED');
  }, 30000);

  it('cannot revive an order when cancellation races a later simulator read', async () => {
    const id = await makeOrder();
    await Promise.allSettled([cancelOrder(a.user.id, id, base, 1), getOrder(a.user.id, id, at(600), 1)]);
    const final = await getOrder(a.user.id, id, at(600), 1);
    expect(['CANCELLED', 'OUT_FOR_DELIVERY']).toContain(final.status);
    const events = await getDb().select().from(orderEvents).where(eq(orderEvents.orderId, id));
    expect(new Set(events.map((event) => event.status)).size).toBe(events.length);
    if (final.status === 'CANCELLED') expect(events.map((event) => event.status).sort()).toEqual(['CANCELLED', 'PLACED']);
    else expect(events.some((event) => event.status === 'CANCELLED')).toBe(false);
  }, 30000);
});
