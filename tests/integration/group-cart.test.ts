import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { POST as share } from '@/app/api/group/route';
import { GET as readGroup, DELETE as close } from '@/app/api/group/[token]/route';
import { POST as add } from '@/app/api/group/[token]/items/route';
import { POST as place } from '@/app/api/orders/route';
import { GET as readPrivateCart } from '@/app/api/cart/route';
import { groupTokenHash } from '@/app/api/group/group';
import { getDb } from '@/db';
import { auditLog, carts, confirmations, groupSessions, orders, profiles, users } from '@/db/schema';
import { signup } from '@/services/auth';
import { setCartItem } from '@/services/cart';
import { placeOrder, previewOrder } from '@/services/orders';

const origin = 'http://localhost:3000';
const groupUrl = '/api/group';
const safe = 'D0003';
const cost = 343;
const ids: string[] = [];
let host: Awaited<ReturnType<typeof signup>>;
let other: Awaited<ReturnType<typeof signup>>;

function request(path: string, method: string, body?: object, session?: string) {
  return new Request(origin + path, {
    method, headers: {
      ...(session ? { Cookie: `twiggy_session=${session}` } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}

const context = (token: string) => ({ params: Promise.resolve({ token }) });
const read = (token: string) => readGroup(request(`${groupUrl}/${token}`, 'GET'), context(token));
const guestAdd = (token: string, body: object = { guestName: 'Sam', dishId: safe, quantity: 1 }) =>
  add(request(`${groupUrl}/${token}/items`, 'POST', body), context(token));
const revoke = (token: string, session?: string) =>
  close(request(`${groupUrl}/${token}`, 'DELETE', undefined, session), context(token));

async function openLink() {
  const response = await share(request(groupUrl, 'POST', undefined, host.sessionToken));
  expect(response.status).toBe(201);
  return await response.json() as { token: string; sharePath: string; expiresAt: string };
}

beforeAll(async () => {
  host = await signup(`group-${randomUUID()}@example.com`, 'group-test-password');
  ids.push(host.user.id);
  other = await signup(`group-${randomUUID()}@example.com`, 'group-test-password');
  ids.push(other.user.id);
  await getDb().update(profiles).set({
    city: 'Bengaluru', diet: 'veg', allergens: ['peanut'], defaultBudget: 1500,
  }).where(eq(profiles.userId, host.user.id));
}, 30000);

afterAll(async () => {
  if (!ids.length) return;
  const db = getDb();
  await db.batch([
    db.delete(auditLog).where(inArray(auditLog.userId, ids)),
    db.delete(confirmations).where(inArray(confirmations.userId, ids)),
    db.delete(orders).where(inArray(orders.userId, ids)),
    db.delete(carts).where(inArray(carts.userId, ids)),
    db.delete(users).where(inArray(users.id, ids)),
  ]);
}, 30000);

it('shares the host cart and increments a dish safely across concurrent named guests', async () => {
  expect((await share(request(groupUrl, 'POST'))).status).toBe(401);
  expect((await share(request(groupUrl, 'POST', undefined, host.sessionToken))).status).toBe(409);
  await setCartItem(host.user.id, { dishId: safe, quantity: 1 });
  const { token, expiresAt, sharePath } = await openLink();
  expect(sharePath).toBe(`/group/${token}`);
  expect(Date.parse(expiresAt) - Date.now()).toBeGreaterThan(29 * 60_000);
  const first = await (await read(token)).json();
  expect(first).toMatchObject({
    status: 'active', restaurant: { id: 'R001' }, expiresAt,
    cart: { items: [{ dishId: safe, quantity: 1, addedByName: null }], total: cost },
  });
  expect(JSON.stringify(first)).not.toContain(host.user.id);
  expect(first.permittedDishes.map(({ id }: { id: string }) => id)).toContain(safe);
  expect(first.permittedDishes.map(({ id }: { id: string }) => id)).not.toContain('D0010');
  const results = await Promise.all([
    guestAdd(token, { guestName: 'Sam', dishId: safe, quantity: 1 }),
    guestAdd(token, { guestName: 'Priya', dishId: safe, quantity: 1 }),
  ]);
  expect(await Promise.all(results.map(async result => [result.status, await result.json()]))).toEqual([
    [200, { added: true }], [200, { added: true }],
  ]);
  const snapshot = await (await read(token)).json();
  expect(snapshot.cart).toMatchObject({ total: cost * 3, budgetRemaining: 1500 - cost * 3,
    version: first.cart.version + 2, items: [{ dishId: safe, quantity: 3, addedByName: expect.stringMatching(/^(Sam|Priya)$/) }],
  });
  const hostCart = await readPrivateCart(request('/api/cart', 'GET', undefined, host.sessionToken));
  expect((await hostCart.json()).items[0].addedByName).toEqual(snapshot.cart.items[0].addedByName);
}, 60000);

it('rejects guest removals, checkout, and diet, allergen, and budget violations', async () => {
  await setCartItem(host.user.id, { dishId: safe, quantity: 1 });
  const { token } = await openLink();
  const before = await (await read(token)).json();
  expect((await guestAdd(token, { guestName: 'Sam', dishId: safe, quantity: 0 })).status).toBe(400);
  expect((await guestAdd(token, { guestName: 'Sam', dishId: safe, quantity: 1, replaceCart: true })).status).toBe(400);
  expect((await revoke(token)).status).toBe(401);
  expect((await revoke(token, other.sessionToken)).status).toBe(404);
  expect((await place(request('/api/orders', 'POST', { confirmationId: randomUUID() }))).status).toBe(401);
  for (const [dishId, quantity, reasonCode] of [
    ['D0010', 1, 'ALLERGEN_CONFLICT'], ['D0002', 1, 'DIET_CONFLICT'], [safe, 5, 'BUDGET_EXCEEDED'],
  ] as const) {
    const response = await guestAdd(token, { guestName: 'Sam', dishId, quantity });
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ error: { reasonCode } });
  }
  expect((await (await read(token)).json()).cart).toEqual(before.cart);
}, 60000);

it('revokes, expires, and closes the link atomically on host checkout', async () => {
  await setCartItem(host.user.id, { dishId: safe, quantity: 1 });
  const closed = await openLink();
  expect((await revoke(closed.token, host.sessionToken)).status).toBe(200);
  expect((await read(closed.token)).status).toBe(410);
  expect((await guestAdd(closed.token)).status).toBe(410);
  const expired = await openLink();
  await getDb().update(groupSessions).set({ expiresAt: new Date('2000-01-01T00:00:00Z') })
    .where(eq(groupSessions.shareTokenHash, groupTokenHash(expired.token)));
  expect((await read(expired.token)).status).toBe(410);
  expect((await guestAdd(expired.token)).status).toBe(410);
  const current = await openLink();
  expect((await read(expired.token)).status).toBe(404);
  const preview = await previewOrder(host.user.id);
  expect((await guestAdd(current.token)).status).toBe(200);
  await expect(placeOrder(host.user.id, { confirmationId: preview.confirmationId }))
    .rejects.toMatchObject({ reasonCode: 'CONFIRMATION_STALE' });
  const updated = await previewOrder(host.user.id);
  expect(await placeOrder(host.user.id, { confirmationId: updated.confirmationId })).toMatchObject({ total: cost * 2 });
  expect((await read(current.token)).status).toBe(410);
  expect((await guestAdd(current.token)).status).toBe(410);
  const [stored] = await getDb().select().from(groupSessions).where(eq(groupSessions.shareTokenHash, groupTokenHash(current.token)));
  expect(stored.closedAt).toBeInstanceOf(Date);
}, 60000);
