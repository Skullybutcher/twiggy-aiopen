import { and, eq, isNull, sql } from 'drizzle-orm';
import { getDb } from '@/db';
import { groupSessions } from '@/db/schema';
import { assertSameOrigin, getSessionUser } from '@/services/auth';
import { viewGroupCart } from '@/services/cart';
import { activeGroup, groupError, groupJson, groupTokenHash, validGroupToken } from '../group';

type Context = { params: Promise<{ token: string }> };

export async function GET(request: Request, { params }: Context) {
  try {
    const group = await activeGroup((await params).token);
    const includeMenu = new URL(request.url).searchParams.get('cart') !== '1';
    return groupJson({ status: 'active', expiresAt: group.expiresAt, ...await viewGroupCart(group, includeMenu) });
  } catch (error) {
    return groupError(error);
  }
}

export async function DELETE(request: Request, { params }: Context) {
  try {
    assertSameOrigin(request);
    const host = await getSessionUser(request);
    if (!host) return groupJson({ error: 'Only the host can close a group link.' }, 401);
    const { token } = await params;
    if (!validGroupToken(token)) return groupJson({ error: 'Group link not found.' }, 404);
    const [closed] = await getDb().update(groupSessions).set({ closedAt: sql`now()` }).where(and(
      eq(groupSessions.shareTokenHash, groupTokenHash(token)), eq(groupSessions.hostId, host.userId),
      isNull(groupSessions.closedAt),
    )).returning({ id: groupSessions.id });
    return closed ? groupJson({ closed: true }) : groupJson({ error: 'Group link not found.' }, 404);
  } catch (error) {
    return groupError(error);
  }
}
