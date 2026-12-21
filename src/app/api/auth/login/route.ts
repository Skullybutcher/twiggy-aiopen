import { NextResponse } from 'next/server';
import { assertSameOrigin, authErrorResponse, login, loginInput, sessionCookieOptions } from '@/services/auth';

export async function POST(request: Request): Promise<Response> {
  try {
    assertSameOrigin(request);
    const input = loginInput.parse(await request.json());
    const { user, sessionToken } = await login(input.email, input.password);
    const response = NextResponse.json({ user });
    response.cookies.set('twiggy_session', sessionToken, sessionCookieOptions());
    return response;
  } catch (error: unknown) {
    return authErrorResponse(error);
  }
}
