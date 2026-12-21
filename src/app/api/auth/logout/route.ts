import { NextResponse } from 'next/server';
import { assertSameOrigin, authErrorResponse, logout, readSessionToken, sessionCookieOptions } from '@/services/auth';

export async function POST(request: Request): Promise<Response> {
  try {
    assertSameOrigin(request);
    const token = readSessionToken(request);
    if (token) await logout(token);
    const response = NextResponse.json({ ok: true });
    response.cookies.set('twiggy_session', '', { ...sessionCookieOptions(), maxAge: 0 });
    return response;
  } catch (error: unknown) {
    return authErrorResponse(error);
  }
}
