import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { loadEnvFile } from 'node:process';
import { inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DELETE, GET, POST } from '@/app/api/tokens/route';
import { getDb } from '@/db';
import { auditLog, users } from '@/db/schema';
import { listAuditLogs, logToolCall } from '@/services/audit';
import { signup } from '@/services/auth';
import { authenticateBearerToken, createApiToken } from '@/services/tokens';

if (!process.env.DATABASE_URL) {
  const path = ['.env.local', '.env'].find((file) => existsSync(file));
  if (path) loadEnvFile(path);
}

const url = 'http://localhost:3000/api/tokens';
const emails = [`token-${randomUUID()}@example.com`, `token-${randomUUID()}@example.com`];
const userIds: string[] = [];
let a: Awaited<ReturnType<typeof signup>>;
let b: Awaited<ReturnType<typeof signup>>;

function request(method: string, session?: string, body?: unknown, query = '') {
  return new Request(url + query, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(session ? { cookie: `twiggy_session=${session}` } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

function bearer(token: string, method = 'GET') {
  return new Request(url, { method, headers: { authorization: `Bearer ${token}` } });
}

describe('token management and audit activity', () => {
  beforeAll(async () => {
    a = await signup(emails[0], 'token-test-password');
    userIds.push(a.user.id);
    b = await signup(emails[1], 'token-test-password');
    userIds.push(b.user.id);
  }, 30000);

  afterAll(async () => {
    const db = getDb();
    if (userIds.length) await db.delete(auditLog).where(inArray(auditLog.userId, userIds));
    await db.delete(users).where(inArray(users.email, emails));
  }, 30000);

  it('requires a session even when a valid bearer token is supplied', async () => {
    const { token } = await createApiToken(a.user.id, { label: 'Bearer only' });
    for (const [method, handler] of [['GET', GET], ['POST', POST], ['DELETE', DELETE]] as const) {
      expect((await handler(request(method))).status).toBe(401);
      expect((await handler(bearer(token, method))).status).toBe(401);
    }
  }, 30000);

  it('creates, lists, and revokes a token without disclosing stored credentials', async () => {
    const before = Date.now();
    const response = await POST(request('POST', a.sessionToken, { label: '  Assistant  ', spendLimit: 1000 }));
    expect(response.status).toBe(201);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const { token, tokenId, expiresAt, ...metadata } = await response.json();
    expect(metadata).toEqual({ label: 'Assistant', spendLimit: 1000 });
    const ninetyDays = 90 * 86400000;
    expect(Date.parse(expiresAt)).toBeGreaterThanOrEqual(before + ninetyDays);
    expect(Date.parse(expiresAt)).toBeLessThanOrEqual(Date.now() + ninetyDays);
    expect(await authenticateBearerToken(bearer(token))).toEqual({ userId: a.user.id, tokenId, spendLimit: 1000 });

    const listing = await GET(request('GET', a.sessionToken));
    expect(listing.status).toBe(200);
    const { tokens } = await listing.json();
    expect(tokens[0]).toEqual({
      id: tokenId, label: 'Assistant', spendLimit: 1000, expiresAt,
      revokedAt: null, createdAt: expect.any(String),
    });

    const revoked = await DELETE(request('DELETE', a.sessionToken, undefined, `?id=${tokenId}`));
    expect(revoked.status).toBe(200);
    expect(await revoked.json()).toEqual({ revoked: true });
    expect(await authenticateBearerToken(bearer(token))).toBeNull();
    const afterRevoke = await (await GET(request('GET', a.sessionToken))).json();
    expect(afterRevoke.tokens[0]).toMatchObject({ id: tokenId, revokedAt: expect.any(String) });
    expect((await DELETE(request('DELETE', a.sessionToken, { id: tokenId }))).status).toBe(404);
  }, 30000);

  it('isolates token ownership and accepts a JSON revocation body', async () => {
    const { token, tokenId } = await createApiToken(b.user.id, { label: 'Other assistant' });
    const response = await GET(request('GET', a.sessionToken, undefined, `?userId=${b.user.id}`));
    expect(response.status).toBe(200);
    expect((await response.json()).tokens).not.toContainEqual(expect.objectContaining({ id: tokenId }));
    expect((await DELETE(request('DELETE', a.sessionToken, { id: tokenId }))).status).toBe(404);
    expect(await authenticateBearerToken(bearer(token))).toMatchObject({ userId: b.user.id });
    expect((await DELETE(request('DELETE', b.sessionToken, { id: tokenId }))).status).toBe(200);
  }, 30000);

  it('checks mutation origins and validates inputs', async () => {
    const input = { label: 'Assistant', spendLimit: null, expiresInDays: 1 };
    const post = request('POST', a.sessionToken, input);
    const remove = request('DELETE', a.sessionToken, { id: randomUUID() });
    post.headers.set('origin', 'https://other.example');
    remove.headers.set('origin', 'https://other.example');
    expect((await POST(post)).status).toBe(403);
    expect((await DELETE(remove)).status).toBe(403);

    for (const invalid of [{ label: ' ' }, { spendLimit: 0 }, { expiresInDays: 1.5 }, { expiresInDays: 366 }]) {
      expect((await POST(request('POST', a.sessionToken, { ...input, ...invalid }))).status).toBe(400);
    }
    expect((await DELETE(request('DELETE', a.sessionToken, undefined, '?id=invalid'))).status).toBe(400);
    const created = await POST(request('POST', a.sessionToken, input));
    expect(created.status).toBe(201);
    const { spendLimit, expiresAt } = await created.json();
    expect(spendLimit).toBeNull();
    expect(Date.parse(expiresAt) - Date.now()).toBeGreaterThan(23 * 3600000);
    expect(Date.parse(expiresAt) - Date.now()).toBeLessThanOrEqual(86400000);
  }, 30000);

  it('records allowlisted metadata and lists only the owner’s most recent activity', async () => {
    const { token, tokenId } = await createApiToken(a.user.id, { label: 'Audited assistant' });
    const call = { userId: a.user.id, tokenId, tool: 'view_cart', outcome: 'success', durationMs: 8 };
    await logToolCall({ ...call, token, description_raw: 'untrusted description' } as typeof call);
    await logToolCall({ userId: b.user.id, tool: 'get_menu', outcome: 'success', durationMs: 7 });
    await logToolCall({ ...call, tool: 'add_to_cart', outcome: 'blocked', reasonCode: 'ALLERGEN_CONFLICT', durationMs: 11 });

    const rows = await listAuditLogs(a.user.id);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      userId: a.user.id, tokenId, tool: 'add_to_cart', outcome: 'blocked',
      reasonCode: 'ALLERGEN_CONFLICT', durationMs: 11,
    });
    expect(rows[1]).toMatchObject({ ...call, reasonCode: null });
    expect(JSON.stringify(rows).includes(token)).toBe(false);
    expect(JSON.stringify(rows)).not.toContain('untrusted description');
    expect(await listAuditLogs(a.user.id, 1)).toEqual(rows.slice(0, 1));
    expect(await listAuditLogs(b.user.id)).toMatchObject([{ userId: b.user.id, tokenId: null, tool: 'get_menu' }]);
    const activity = await GET(request('GET', a.sessionToken));
    expect(activity.status).toBe(200);
    expect((await activity.json()).recentActivity).toEqual(JSON.parse(JSON.stringify(rows)));
  }, 30000);
});
