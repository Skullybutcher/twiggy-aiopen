import { createHash } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { getDb } from '@/db';
import { groupSessions } from '@/db/schema';
import { authErrorResponse } from '@/services/auth';
import { CartConcurrencyError, DishNotFoundError, GroupCartClosedError, GroupCartQuantityError, GuardrailError } from '@/services/cart';
import { ProfileNotFoundError } from '@/services/profile';

export function groupJson(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' } });
}

export const groupTokenHash = (token: string) => createHash('sha256').update(token).digest('hex');
export const validGroupToken = (token: string) => /^[a-f0-9]{64}$/.test(token);

class GroupNotFoundError extends Error {}

export async function activeGroup(token: string) {
  if (!validGroupToken(token)) throw new GroupNotFoundError();
  const [group] = await getDb().select({
    ...groupColumns,
    active: sql<boolean>`${groupSessions.closedAt} IS NULL AND ${groupSessions.expiresAt} > clock_timestamp()`,
  }).from(groupSessions).where(eq(groupSessions.shareTokenHash, groupTokenHash(token)));
  if (!group) throw new GroupNotFoundError();
  if (!group.active || !group.restaurantId) throw new GroupCartClosedError();
  return { ...group, restaurantId: group.restaurantId };
}

const groupColumns = {
  id: groupSessions.id, hostId: groupSessions.hostId, cartId: groupSessions.cartId,
  restaurantId: groupSessions.restaurantId, shareTokenHash: groupSessions.shareTokenHash,
  expiresAt: groupSessions.expiresAt,
};

export function groupError(error: unknown) {
  if (error instanceof GroupNotFoundError) return groupJson({ error: 'Group link not found.' }, 404);
  if (error instanceof GroupCartClosedError) return groupJson({ error: error.message }, 410);
  if (error instanceof GuardrailError) return groupJson({ error: { reasonCode: error.reasonCode, message: error.message } }, 422);
  if (error instanceof DishNotFoundError || error instanceof ProfileNotFoundError) return groupJson({ error: error.message }, 404);
  if (error instanceof GroupCartQuantityError) return groupJson({ error: error.message }, 422);
  if (error instanceof CartConcurrencyError) return groupJson({ error: error.message }, 409);
  if (error instanceof SyntaxError || error instanceof z.ZodError) return groupJson({ error: 'Invalid group cart request.' }, 400);
  const response = authErrorResponse(error);
  return response.status === 403 ? groupJson({ error: 'Invalid origin.' }, 403)
    : groupJson({ error: 'Group cart unavailable.' }, 503);
}
