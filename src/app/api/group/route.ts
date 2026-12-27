import { randomBytes } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { getDb } from '@/db';
import { carts, groupSessions } from '@/db/schema';
import { clientIp, rateLimit } from '@/lib/rate-limit';
import { assertSameOrigin, getSessionUser } from '@/services/auth';
import { groupError, groupJson, groupTokenHash } from './group';

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const host = await getSessionUser(request);
    if (!host) return groupJson({ error: 'Sign in to share your cart.' }, 401);
    const limited = rateLimit('chat', `group-host:${host.userId}:${clientIp(request)}`);
    if (limited) return limited;
    const token = randomBytes(32).toString('hex');
    const { rows } = await getDb().execute(sql`
      WITH current_cart AS (
        SELECT id, restaurant_id FROM ${carts} WHERE user_id=${host.userId} AND restaurant_id IS NOT NULL FOR UPDATE
      )
      INSERT INTO ${groupSessions} (cart_id,host_id,restaurant_id,share_token_hash)
      SELECT id,${host.userId}::uuid,restaurant_id,${groupTokenHash(token)} FROM current_cart
      ON CONFLICT (cart_id) WHERE closed_at IS NULL AND restaurant_id IS NOT NULL DO UPDATE
      SET share_token_hash=EXCLUDED.share_token_hash, restaurant_id=EXCLUDED.restaurant_id,
        created_at=now(), expires_at=now() + interval '30 minutes'
      RETURNING expires_at AS "expiresAt"`);
    if (!rows[0]) return groupJson({ error: 'Add an item to your cart before sharing a group link.' }, 409);
    return groupJson({ token, sharePath: `/group/${token}`, expiresAt: new Date(String(rows[0].expiresAt)).toISOString() }, 201);
  } catch (error) {
    return groupError(error);
  }
}
