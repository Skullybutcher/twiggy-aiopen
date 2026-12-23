import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { NextResponse } from 'next/server';
import { getDb } from '@/db';
import { profiles, sessions, users } from '@/db/schema';
import { clientIp, rateLimit } from '@/lib/rate-limit';
import { assertSameOrigin, authErrorResponse, sessionCookieOptions } from '@/services/auth';
import { cityCentres } from '@/services/profile';

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const limited = rateLimit('demo', clientIp(request));
    if (limited) return limited;

    const id = randomUUID();
    const sessionToken = randomBytes(32).toString('hex');
    const cookieOptions = sessionCookieOptions();
    const user = { city: 'Hyderabad', diet: 'veg', allergens: ['peanut'], defaultBudget: 500 } as const;
    const publicProfile = { ...user, allergens: [...user.allergens] };
    const db = getDb();
    await db.batch([
      db.insert(users).values({ id, email: `demo_${id}@twiggy.local`, isEval: true, passwordHash: '!eval_no_password' }),
      db.insert(profiles).values({
        userId: id, ...publicProfile, address: '15 Tank Bund Road, Hyderabad', ...cityCentres.Hyderabad,
      }),
      db.insert(sessions).values({
        userId: id, tokenHash: createHash('sha256').update(sessionToken).digest('hex'),
        expiresAt: new Date(Date.now() + cookieOptions.maxAge * 1000),
      }),
    ]);
    const response = NextResponse.json({ ok: true, redirectTo: '/chat', user: publicProfile }, {
      status: 201, headers: { 'Cache-Control': 'no-store' },
    });
    response.cookies.set('twiggy_session', sessionToken, cookieOptions);
    return response;
  } catch (error) {
    const response = authErrorResponse(error);
    return response.status === 500 ? NextResponse.json({ error: 'Demo unavailable' }, { status: 500 }) : response;
  }
}
