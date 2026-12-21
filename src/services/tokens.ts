import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { hash } from 'bcryptjs';
import { and, desc, eq, gt, isNull, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { getDb } from '@/db';
import { apiTokens, profiles, users } from '@/db/schema';
import { allergensInput, cityCentres, cityInput, dietInput } from '@/services/profile';

const digest = (token: string) => createHash('sha256').update(token).digest('hex');
const apiTokenOptions = z.strictObject({
  label: z.string().trim().min(1).max(100),
  spendLimit: z.number().int().min(0).max(2147483647).optional(),
  expiresAt: z.date().optional(),
});

function newApiToken(userId: string, options: z.infer<typeof apiTokenOptions>) {
  const token = randomBytes(32).toString('hex');
  const tokenId = randomUUID();
  return {
    token,
    tokenId,
    row: { id: tokenId, userId, tokenHash: digest(token), ...options },
  };
}

export async function createApiToken(userId: string, options: z.input<typeof apiTokenOptions>) {
  const created = newApiToken(userId, apiTokenOptions.parse(options));
  await getDb().insert(apiTokens).values(created.row);
  return { token: created.token, tokenId: created.tokenId };
}

export async function listApiTokens(userId: string) {
  return getDb().select({
    id: apiTokens.id,
    label: apiTokens.label,
    spendLimit: apiTokens.spendLimit,
    expiresAt: apiTokens.expiresAt,
    revokedAt: apiTokens.revokedAt,
    createdAt: apiTokens.createdAt,
  }).from(apiTokens)
    .where(eq(apiTokens.userId, userId))
    .orderBy(sql`${apiTokens.createdAt} desc nulls last`, desc(apiTokens.id));
}

export class ApiTokenNotFoundError extends Error {
  constructor() {
    super('Token not found');
  }
}

export async function revokeApiToken(userId: string, tokenId: string): Promise<void> {
  const [revoked] = await getDb().update(apiTokens).set({ revokedAt: new Date() })
    .where(and(eq(apiTokens.id, tokenId), eq(apiTokens.userId, userId), isNull(apiTokens.revokedAt)))
    .returning({ id: apiTokens.id });
  if (!revoked) throw new ApiTokenNotFoundError();
}

export async function authenticateBearerToken(request: Request): Promise<{
  userId: string; tokenId: string; spendLimit: number | null;
} | null> {
  const match = /^Bearer ([a-f0-9]{64})$/i.exec(request.headers.get('authorization') ?? '');
  if (!match) return null;
  const [token] = await getDb().select({ userId: apiTokens.userId, tokenId: apiTokens.id, spendLimit: apiTokens.spendLimit })
    .from(apiTokens)
    .where(and(
      eq(apiTokens.tokenHash, digest(match[1])),
      isNull(apiTokens.revokedAt),
      or(isNull(apiTokens.expiresAt), gt(apiTokens.expiresAt, sql`now()`)),
    )).limit(1);
  // Legacy schema permits NULL owners; such tokens must never authenticate.
  return token?.userId ? { ...token, userId: token.userId } : null;
}

export const evalTokenInput = z.strictObject({
  diet: dietInput,
  allergens: allergensInput,
  city: cityInput,
  budget: z.number().int().positive().max(2147483647),
});

export async function provisionEvalUser(input: unknown): Promise<{ token: string }> {
  const parsed = evalTokenInput.parse(input);
  const userId = randomUUID();
  const randomPassword = randomBytes(32).toString('hex');
  // Match the password format used by the auth service; no usable password is returned.
  const passwordHash = await hash(createHash('sha256').update(randomPassword).digest('base64'), 12);
  const token = newApiToken(userId, { label: 'eval', expiresAt: new Date(Date.now() + 90 * 86400000) });
  const db = getDb();
  await db.batch([
    db.insert(users).values({ id: userId, email: `eval_${userId}@twiggy.local`, passwordHash, isEval: true }),
    db.insert(profiles).values({
      userId, diet: parsed.diet, allergens: parsed.allergens,
      city: parsed.city, defaultBudget: parsed.budget,
      address: `${parsed.city} City Centre`, ...cityCentres[parsed.city],
    }),
    db.insert(apiTokens).values(token.row),
  ]);
  return { token: token.token };
}
