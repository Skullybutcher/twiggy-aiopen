import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { compare, hash } from 'bcryptjs';
import { and, eq, gt } from 'drizzle-orm';
import { NextRequest, NextResponse } from 'next/server';
import { z, ZodError } from 'zod';
import { getDb } from '@/db';
import { profiles, sessions, users } from '@/db/schema';

const SESSION_SECONDS = 60 * 60 * 24 * 7;
const emailInput = z.string().trim().toLowerCase().pipe(z.email());
export const signupInput = z.object({ email: emailInput, password: z.string().min(8).max(128) });
export const loginInput = z.object({ email: emailInput, password: z.string().max(128) });

export class AuthConflictError extends Error {
  constructor() { super('Email is already registered'); }
}
export class AuthUnauthorizedError extends Error {
  constructor() { super('Invalid email or password'); }
}
class AuthOriginError extends Error {}

const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex');
// Encode before bcrypt so the complete 128-character password is used despite
// bcrypt's 72-byte limit. This format must also be used for password verification.
const passwordInput = (password: string) => createHash('sha256').update(password).digest('base64');
let dummyHash: Promise<string> | undefined;

function newSession(userId: string) {
  const sessionToken = randomBytes(32).toString('hex');
  return {
    sessionToken,
    row: {
      userId,
      tokenHash: tokenHash(sessionToken),
      expiresAt: new Date(Date.now() + SESSION_SECONDS * 1000),
    },
  };
}

function isDuplicateEmail(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  if ('code' in error && error.code === '23505' && 'constraint' in error && error.constraint === 'users_email_unique') return true;
  return 'cause' in error && isDuplicateEmail(error.cause);
}

export async function signup(email: string, password: string) {
  const input = signupInput.parse({ email, password });
  const user = { id: randomUUID(), email: input.email };
  const session = newSession(user.id);
  const passwordHash = await hash(passwordInput(input.password), 12);
  const db = getDb();
  try {
    // Pre-generated IDs let all three inserts run in a single HTTP transaction.
    await db.batch([
      db.insert(users).values({ ...user, passwordHash }),
      db.insert(profiles).values({ userId: user.id, diet: 'veg', allergens: [], defaultBudget: 500 }),
      db.insert(sessions).values(session.row),
    ]);
  } catch (error: unknown) {
    if (isDuplicateEmail(error)) throw new AuthConflictError();
    throw error;
  }
  return { user, sessionToken: session.sessionToken };
}

export async function login(email: string, password: string) {
  const input = loginInput.parse({ email, password });
  const db = getDb();
  const [user] = await db.select({ id: users.id, email: users.email, passwordHash: users.passwordHash })
    .from(users).where(eq(users.email, input.email)).limit(1);
  // Run the same bcrypt comparison even when the email is unknown.
  const fallback = await (dummyHash ??= hash(passwordInput('unused-login-placeholder'), 12));
  const valid = await compare(passwordInput(input.password), user?.passwordHash ?? fallback);
  if (!user || !valid) throw new AuthUnauthorizedError();
  const session = newSession(user.id);
  await db.insert(sessions).values(session.row);
  return { user: { id: user.id, email: user.email }, sessionToken: session.sessionToken };
}

export async function logout(sessionToken: string): Promise<void> {
  await getDb().delete(sessions).where(eq(sessions.tokenHash, tokenHash(sessionToken)));
}

export function readSessionToken(request: Request): string | undefined {
  return new NextRequest(request.url, { headers: request.headers }).cookies.get('twiggy_session')?.value;
}

export async function getSessionUser(request: Request): Promise<{ userId: string; email: string } | null> {
  const token = readSessionToken(request);
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return null;
  const [user] = await getDb().select({ userId: users.id, email: users.email })
    .from(sessions).innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.tokenHash, tokenHash(token)), gt(sessions.expiresAt, new Date())))
    .limit(1);
  return user ?? null;
}

export function sessionCookieOptions() {
  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: SESSION_SECONDS,
  };
}

export function assertSameOrigin(request: Request): void {
  const origin = request.headers.get('origin');
  if (origin && origin !== new URL(request.url).origin) throw new AuthOriginError();
}

export function authErrorResponse(error: unknown): NextResponse {
  if (error instanceof ZodError || error instanceof SyntaxError) {
    return NextResponse.json({ error: 'Invalid input' }, { status: 400 });
  }
  if (error instanceof AuthConflictError) return NextResponse.json({ error: error.message }, { status: 409 });
  if (error instanceof AuthUnauthorizedError) return NextResponse.json({ error: error.message }, { status: 401 });
  if (error instanceof AuthOriginError) return NextResponse.json({ error: 'Invalid origin' }, { status: 403 });
  // Never return or log raw DB errors: they can include query parameters.
  return NextResponse.json({ error: 'Authentication unavailable' }, { status: 500 });
}
