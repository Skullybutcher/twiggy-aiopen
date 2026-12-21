import { NextResponse } from 'next/server';
import { assertSameOrigin, authErrorResponse, getSessionUser } from '@/services/auth';
import { getProfile, ProfileNotFoundError, updateProfile } from '@/services/profile';

function errorResponse(error: unknown): Response {
  if (error instanceof ProfileNotFoundError) return NextResponse.json({ error: error.message }, { status: 404 });
  const response = authErrorResponse(error);
  return response.status === 500
    ? NextResponse.json({ error: 'Profile unavailable' }, { status: 500 }) : response;
}

export async function GET(request: Request): Promise<Response> {
  try {
    const user = await getSessionUser(request);
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    return NextResponse.json(await getProfile(user.userId));
  } catch (error: unknown) {
    return errorResponse(error);
  }
}

export async function PATCH(request: Request): Promise<Response> {
  try {
    const user = await getSessionUser(request);
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    assertSameOrigin(request);
    return NextResponse.json(await updateProfile(user.userId, await request.json()));
  } catch (error: unknown) {
    return errorResponse(error);
  }
}
