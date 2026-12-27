import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { loadEnvFile } from 'node:process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { getDb } from '@/db';
import { apiTokens, profiles, users } from '@/db/schema';
import { AuthUnauthorizedError, login, signup } from '@/services/auth';
import { authenticateBearerToken, createApiToken } from '@/services/tokens';
import { GET, PATCH } from '@/app/api/profile/route';
import { POST as evalToken } from '@/app/api/eval/token/route';

if (!process.env.DATABASE_URL) {
  const path = ['.env.local', '.env'].find((file) => existsSync(file));
  if (path) loadEnvFile(path);
}

const testEmails = [`profile-${randomUUID()}@example.com`, `profile-${randomUUID()}@example.com`];
const evalIds: string[] = [];
let a: Awaited<ReturnType<typeof signup>>;
let b: Awaited<ReturnType<typeof signup>>;
const digest = (token: string) => createHash('sha256').update(token).digest('hex');
function profileRequest(method: string, sessionToken?: string, body?: unknown): Request {
  return new Request('http://localhost:3000/api/profile', {
    method,
    headers: { 'content-type': 'application/json', ...(sessionToken ? { cookie: `twiggy_session=${sessionToken}` } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
function bearer(token?: string): Request {
  return new Request('http://localhost:3000/mcp', { headers: token ? { authorization: `Bearer ${token}` } : {} });
}
function evalRequest(body: unknown): Request {
  return new Request('http://localhost:3000/api/eval/token', {
    method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://external-harness.example' },
    body: JSON.stringify(body),
  });
}

describe('profile and eval tokens with Neon', () => {
  beforeAll(async () => {
    a = await signup(testEmails[0], 'profile-test-password');
    b = await signup(testEmails[1], 'profile-test-password');
  }, 30000);
  afterAll(async () => {
    const db = getDb();
    await db.delete(users).where(inArray(users.email, testEmails));
    if (evalIds.length) await db.delete(users).where(inArray(users.id, evalIds));
    expect(await db.select({ id: users.id }).from(users).where(inArray(users.email, testEmails))).toHaveLength(0);
    if (evalIds.length) {
      expect(await db.select({ id: apiTokens.id }).from(apiTokens).where(inArray(apiTokens.userId, evalIds))).toHaveLength(0);
    }
  }, 30000);

  it('requires sessions for GET and PATCH', async () => {
    expect((await GET(profileRequest('GET'))).status).toBe(401);
    expect((await PATCH(profileRequest('PATCH', undefined, { diet: 'nonveg' }))).status).toBe(401);
  });

  it('reads defaults and persists normalized profile updates', async () => {
    const response = await GET(profileRequest('GET', a.sessionToken));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ userId: a.user.id, diet: 'veg', allergens: [], defaultBudget: 500 });
    const changed = await PATCH(profileRequest('PATCH', a.sessionToken, {
      diet: 'jain', allergens: [' Groundnut ', 'PEANUTS', 'Milk'], city: ' mUmBaI ', default_budget: 700,
    }));
    expect(changed.status).toBe(200);
    expect(await changed.json()).toMatchObject({ userId: a.user.id, diet: 'jain', allergens: ['peanut', 'dairy'], city: 'Mumbai', defaultBudget: 700, lat: 19.076, lng: 72.8777 });
    expect(await (await GET(profileRequest('GET', a.sessionToken))).json()).toMatchObject({ diet: 'jain', city: 'Mumbai', defaultBudget: 700 });
  }, 30000);

  it('preserves explicit coordinates and keeps users isolated', async () => {
    const bBefore = await (await GET(profileRequest('GET', b.sessionToken))).json();
    const response = await PATCH(profileRequest('PATCH', a.sessionToken, { city: 'Delhi', address: '  My address  ', lat: 28.5, lng: 77.1 }));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ userId: a.user.id, city: 'Delhi', address: 'My address', lat: 28.5, lng: 77.1 });
    const unchangedCity = await PATCH(profileRequest('PATCH', a.sessionToken, { city: 'delhi' }));
    expect(await unchangedCity.json()).toMatchObject({ lat: 28.5, lng: 77.1 });
    const attack = await PATCH(profileRequest('PATCH', a.sessionToken, { userId: b.user.id, diet: 'nonveg' }));
    expect(attack.status).toBe(400);
    const readAttempt = new Request(`http://localhost:3000/api/profile?userId=${b.user.id}`, { headers: { cookie: `twiggy_session=${a.sessionToken}` } });
    expect(await (await GET(readAttempt)).json()).toMatchObject({ userId: a.user.id });
    expect(await (await GET(profileRequest('GET', b.sessionToken))).json()).toEqual(bBefore);
  }, 30000);

  it('rejects invalid profile values and cross-origin PATCH requests', async () => {
    for (const body of [{ city: 'Unknown' }, { diet: 'egg' }, { lat: 91 }, { lng: -181 }, { default_budget: -1 }, { default_budget: 50.5 }, { address: 'a'.repeat(201) }, { allergens: [null] }]) {
      expect((await PATCH(profileRequest('PATCH', a.sessionToken, body))).status).toBe(400);
    }
    const incoming = profileRequest('PATCH', a.sessionToken, { diet: 'veg' });
    incoming.headers.set('origin', 'https://untrusted.example');
    expect((await PATCH(incoming)).status).toBe(403);
  }, 30000);

  it('creates hashed bearer tokens and respects expiry and revocation', async () => {
    const created = await createApiToken(a.user.id, { label: 'integration', spendLimit: 800 });
    const [stored] = await getDb().select().from(apiTokens).where(eq(apiTokens.id, created.tokenId));
    expect(stored.tokenHash === created.token).toBe(false);
    expect(stored.tokenHash === digest(created.token)).toBe(true);
    expect(await authenticateBearerToken(bearer(created.token))).toEqual({ userId: a.user.id, tokenId: created.tokenId, spendLimit: 800 });
    await getDb().update(apiTokens).set({ revokedAt: new Date() }).where(eq(apiTokens.id, created.tokenId));
    expect(await authenticateBearerToken(bearer(created.token))).toBeNull();
    const expired = await createApiToken(b.user.id, { label: 'expired', expiresAt: new Date('2000-01-01T00:00:00Z') });
    expect(await authenticateBearerToken(bearer(expired.token))).toBeNull();
    expect(await authenticateBearerToken(bearer())).toBeNull();
    expect(await authenticateBearerToken(bearer('malformed'))).toBeNull();
    expect(await authenticateBearerToken(bearer('0'.repeat(64)))).toBeNull();
  }, 30000);

  it('provisions isolated eval users for all four diets with exact contract and centres', async () => {
    const diets = ['veg', 'jain', 'eggetarian', 'nonveg'] as const;
    const cities = [
      { input: 'Bangalore', name: 'Bengaluru', lat: 12.9716, lng: 77.5946 },
      { input: 'mumbai', name: 'Mumbai', lat: 19.076, lng: 72.8777 },
      { input: 'delhi', name: 'Delhi', lat: 28.6139, lng: 77.209 },
      { input: 'hyderabad', name: 'Hyderabad', lat: 17.385, lng: 78.4867 },
      { input: 'chennai', name: 'Chennai', lat: 13.0827, lng: 80.2707 },
      { input: 'pune', name: 'Pune', lat: 18.5204, lng: 73.8567 },
    ];
    for (const [index, city] of cities.entries()) {
      const diet = diets[index % diets.length];
      const response = await evalToken(evalRequest({ diet, allergens: [' Groundnuts ', 'peanuts'], city: city.input, budget: 500 }));
      expect(response.status).toBe(201);
      const body = await response.json();
      expect(Object.keys(body)).toEqual(['token']);
      expect(/^[a-f0-9]{64}$/.test(body.token)).toBe(true);
      const [stored] = await getDb().select().from(apiTokens).where(eq(apiTokens.tokenHash, digest(body.token)));
      if (stored?.userId) evalIds.push(stored.userId);
      expect(stored?.userId).toBeTruthy();
      expect(stored.tokenHash === body.token).toBe(false);
      expect(stored.label).toBe('eval');
      expect(stored.expiresAt!.getTime() - Date.now()).toBeGreaterThan(89 * 86400000);
      const [user] = await getDb().select().from(users).where(eq(users.id, stored.userId!));
      expect(user.isEval).toBe(true);
      expect(user.email).toMatch(/^eval_[a-f0-9-]+@twiggy\.local$/);
      expect(user.passwordHash).toBe('!eval_no_password');
      if (index === 0) await expect(login(user.email, '!eval_no_password')).rejects.toBeInstanceOf(AuthUnauthorizedError);
      const [profile] = await getDb().select().from(profiles).where(eq(profiles.userId, user.id));
      expect(profile).toMatchObject({ userId: user.id, diet, allergens: ['peanut'], city: city.name, address: `${city.name} City Centre`, lat: city.lat, lng: city.lng, defaultBudget: 500 });
      expect(await authenticateBearerToken(bearer(body.token))).toEqual({ userId: user.id, tokenId: stored.id, spendLimit: null });
    }
    expect(new Set(evalIds).size).toBe(6);
  }, 60000);

  it('accepts the Bangalore alias in a profile update', async () => {
    const response = await PATCH(profileRequest('PATCH', a.sessionToken, { city: ' bAnGaLoRe ' }));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ city: 'Bengaluru', lat: 12.9716, lng: 77.5946 });
  }, 30000);

  it('returns 404 for missing profiles', async () => {
    await getDb().delete(profiles).where(eq(profiles.userId, b.user.id));
    expect((await GET(profileRequest('GET', b.sessionToken))).status).toBe(404);
    expect((await PATCH(profileRequest('PATCH', b.sessionToken, { diet: 'veg' }))).status).toBe(404);
  }, 30000);

  it('rejects invalid eval requests', async () => {
    for (const override of [{ diet: 'egg' }, { budget: -1 }, { budget: 1.5 }, { city: 'Unknown' }, { allergens: null }]) {
      const response = await evalToken(evalRequest({ diet: 'veg', allergens: [], city: 'Pune', budget: 500, ...override }));
      expect(response.status).toBe(400);
      expect(Object.keys(await response.json())).toEqual(['error']);
    }
  });
});
