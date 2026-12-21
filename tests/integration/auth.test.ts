import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { loadEnvFile } from 'node:process';
import { afterAll, describe, expect, it } from 'vitest';
import { compare } from 'bcryptjs';
import { eq, inArray } from 'drizzle-orm';
import { getDb } from '@/db';
import { profiles, sessions, users } from '@/db/schema';
import { getSessionUser } from '@/services/auth';
import { POST as signup } from '@/app/api/auth/signup/route';
import { POST as login } from '@/app/api/auth/login/route';
import { POST as logout } from '@/app/api/auth/logout/route';

if (!process.env.DATABASE_URL) {
  const path = ['.env.local', '.env'].find((file) => existsSync(file));
  if (path) loadEnvFile(path);
}

const email = `auth-test-${randomUUID()}@example.com`;
const otherEmail = `auth-test-${randomUUID()}@example.com`;
const password = 'A'.repeat(100) + 'first';
let token = '';
let userId = '';
const digest = (value: string) => createHash('sha256').update(value).digest('hex');

function request(path: string, body?: unknown, sessionToken?: string): Request {
  return new Request(`http://localhost:3000/api/auth/${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(sessionToken ? { cookie: `twiggy_session=${sessionToken}` } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

function cookieToken(response: Response): string {
  return /twiggy_session=([^;]*)/.exec(response.headers.get('set-cookie') ?? '')?.[1] ?? '';
}

describe('auth routes with Neon', () => {
  afterAll(async () => {
    await getDb().delete(users).where(inArray(users.email, [email, otherEmail]));
    expect(await getDb().select({ id: users.id }).from(users).where(inArray(users.email, [email, otherEmail]))).toHaveLength(0);
  }, 30000);

  it('signs up atomically with a default profile, password hash, and opaque session', async () => {
    const response = await signup(request('signup', { email: ` ${email.toUpperCase()} `, password }));
    expect(response.status).toBe(201);
    const body = await response.json();
    userId = body.user.id;
    expect(body).toEqual({ user: { id: userId, email } });
    token = cookieToken(response);
    expect(/^[a-f0-9]{64}$/.test(token)).toBe(true);
    const cookie = response.headers.get('set-cookie') ?? '';
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect(cookie).toMatch(/Path=\//i);
    expect(cookie).toMatch(/Max-Age=604800/i);
    expect(/; Secure/i.test(cookie)).toBe(process.env.NODE_ENV === 'production');
    const [user] = await getDb().select().from(users).where(eq(users.id, userId));
    expect(user.passwordHash === password).toBe(false);
    expect(/^\$2[aby]\$12\$/.test(user.passwordHash)).toBe(true);
    const prehashed = createHash('sha256').update(password).digest('base64');
    expect(await compare(prehashed, user.passwordHash)).toBe(true);
    const [profile] = await getDb().select().from(profiles).where(eq(profiles.userId, userId));
    expect(profile).toMatchObject({ diet: 'veg', allergens: [], defaultBudget: 500 });
    const [session] = await getDb().select().from(sessions).where(eq(sessions.userId, userId));
    expect(session.tokenHash === token).toBe(false);
    expect(session.tokenHash === digest(token)).toBe(true);
    expect(session.expiresAt.getTime() - Date.now()).toBeGreaterThan(6.9 * 86400000);
    expect(await getSessionUser(request('session', undefined, token))).toEqual({ userId, email });
  }, 30000);

  it('returns 409 for a duplicate normalized email without an extra session', async () => {
    const response = await signup(request('signup', { email, password }));
    expect(response.status).toBe(409);
    expect(response.headers.has('set-cookie')).toBe(false);
    expect((await getDb().select().from(sessions).where(eq(sessions.userId, userId))).length).toBe(1);
  }, 30000);

  it('returns the same 401 for wrong passwords and unknown emails', async () => {
    for (const input of [{ email, password: 'incorrect' }, { email: otherEmail, password }]) {
      const response = await login(request('login', input));
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ error: 'Invalid email or password' });
    }
    const longMismatch = await login(request('login', { email, password: 'A'.repeat(100) + 'other' }));
    expect(longMismatch.status).toBe(401);
  }, 30000);

  it('logs out, clears the cookie, and invalidates the session', async () => {
    const response = await logout(request('logout', undefined, token));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(response.headers.get('set-cookie')).toMatch(/Max-Age=0/i);
    expect((await getDb().select().from(sessions).where(eq(sessions.tokenHash, digest(token)))).length).toBe(0);
    expect(await getSessionUser(request('session', undefined, token))).toBeNull();
  }, 30000);

  it('relogs in with a new working session and rejects expired sessions', async () => {
    const response = await login(request('login', { email: ` ${email.toUpperCase()} `, password }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ user: { id: userId, email } });
    const newToken = cookieToken(response);
    expect(newToken !== token).toBe(true);
    expect(await getSessionUser(request('session', undefined, newToken))).toEqual({ userId, email });
    await getDb().update(sessions).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(sessions.tokenHash, digest(newToken)));
    expect(await getSessionUser(request('session', undefined, newToken))).toBeNull();
  }, 30000);

  it('keeps two users sessions separate', async () => {
    const response = await signup(request('signup', { email: otherEmail, password }));
    expect(response.status).toBe(201);
    const otherToken = cookieToken(response);
    const otherUser = await getSessionUser(request('session', undefined, otherToken));
    expect(otherUser?.email).toBe(otherEmail);
    expect(otherUser?.userId !== userId).toBe(true);
    expect(await getSessionUser(request('session', undefined, token))).toBeNull();
  }, 30000);

  it('rejects cross-origin auth requests', async () => {
    for (const handler of [signup, login, logout]) {
      const incoming = request('cross-origin', { email, password });
      incoming.headers.set('origin', 'https://untrusted.example');
      expect((await handler(incoming)).status).toBe(403);
    }
  });

  it('returns 400 for invalid input and malformed JSON', async () => {
    for (const handler of [signup, login]) {
      expect((await handler(request('invalid', { email: 'not-an-email', password: 'short' }))).status).toBe(400);
      expect((await handler(new Request('http://localhost:3000/api/auth/invalid', { method: 'POST', body: '{' }))).status).toBe(400);
    }
    expect((await signup(request('signup', { email, password: 'a'.repeat(129) }))).status).toBe(400);
    expect(await getSessionUser(request('session'))).toBeNull();
    expect(await getSessionUser(request('session', undefined, 'malformed'))).toBeNull();
    expect((await logout(request('logout'))).status).toBe(200);
  }, 30000);
});
