import { NextResponse } from 'next/server';
import { z } from 'zod';
import { listAuditLogs } from '@/services/audit';
import { assertSameOrigin, authErrorResponse, getSessionUser } from '@/services/auth';
import { ApiTokenNotFoundError, createApiToken, listApiTokens, revokeApiToken } from '@/services/tokens';

const tokenInput = z.strictObject({
  label: z.string().trim().min(1).max(60),
  spendLimit: z.number().int().positive().max(2147483647).nullish(),
  expiresInDays: z.number().int().min(1).max(365).default(90),
});
const revokeInput = z.strictObject({ id: z.uuid() });
const noStore = { 'Cache-Control': 'no-store' };

function unauthorized() {
  return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
}

function errorResponse(error: unknown) {
  if (error instanceof ApiTokenNotFoundError) {
    return NextResponse.json({ error: error.message }, { status: 404 });
  }
  const response = authErrorResponse(error);
  return response.status === 500
    ? NextResponse.json({ error: 'Token management unavailable' }, { status: 500 })
    : response;
}

export async function GET(request: Request): Promise<Response> {
  try {
    const user = await getSessionUser(request);
    if (!user) return unauthorized();
    const [tokens, recentActivity] = await Promise.all([
      listApiTokens(user.userId),
      listAuditLogs(user.userId),
    ]);
    return NextResponse.json({ tokens, recentActivity }, { headers: noStore });
  } catch (error: unknown) {
    return errorResponse(error);
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    const user = await getSessionUser(request);
    if (!user) return unauthorized();
    assertSameOrigin(request);
    const { label, spendLimit, expiresInDays } = tokenInput.parse(await request.json());
    const expiresAt = new Date(Date.now() + expiresInDays * 86400000);
    const created = await createApiToken(user.userId, { label, spendLimit: spendLimit ?? undefined, expiresAt });
    return NextResponse.json({ ...created, label, spendLimit: spendLimit ?? null, expiresAt }, {
      status: 201,
      headers: noStore,
    });
  } catch (error: unknown) {
    return errorResponse(error);
  }
}

export async function DELETE(request: Request): Promise<Response> {
  try {
    const user = await getSessionUser(request);
    if (!user) return unauthorized();
    assertSameOrigin(request);
    const queryId = new URL(request.url).searchParams.get('id');
    const { id } = revokeInput.parse(queryId === null ? await request.json() : { id: queryId });
    await revokeApiToken(user.userId, id);
    return NextResponse.json({ revoked: true });
  } catch (error: unknown) {
    return errorResponse(error);
  }
}
