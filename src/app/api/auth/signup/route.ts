import { NextResponse } from 'next/server';
import { clientIp, rateLimit } from '@/lib/rate-limit';
import { assertSameOrigin, authErrorResponse, signup, signupInput, sessionCookieOptions } from '@/services/auth';

export async function POST(request: Request): Promise<Response> {
  try {
    assertSameOrigin(request);
    const limited = rateLimit('signup', clientIp(request));
    if (limited) return limited;
    const input = signupInput.parse(await request.json());
    const { user, sessionToken } = await signup(input.email, input.password);
    const response = NextResponse.json({ user }, { status: 201 });
    response.cookies.set('twiggy_session', sessionToken, sessionCookieOptions());
    return response;
  } catch (error: unknown) {
    return authErrorResponse(error);
  }
}
