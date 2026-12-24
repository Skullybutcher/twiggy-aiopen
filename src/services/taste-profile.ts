import { eq, sql } from 'drizzle-orm';
import { getDb } from '@/db';
import { orders, orderItems, restaurants, userTasteProfiles } from '@/db/schema';
import type { TasteProfile } from '@/db/schema';
import { verifyDishCards } from '@/services/search';

// Derive bounded rankings from committed orders. Each order contributes once to a dish's frequency.
function tasteSnapshot(userId: string) {
  return sql`
    WITH history AS MATERIALIZED (
      SELECT id, restaurant_id, status, placed_at FROM ${orders} WHERE user_id = ${userId}::uuid
    ), placed AS (
      SELECT history.*, r.name AS restaurant_name, r.cuisine FROM history
      JOIN ${restaurants} r ON r.id = history.restaurant_id WHERE status <> 'CANCELLED'
    ), items AS (
      SELECT placed.*, i.dish_id, i.name AS dish_name, i.unit_price, i.quantity
      FROM placed JOIN ${orderItems} i ON i.order_id = placed.id
    ), dish_ranks AS (
      SELECT dish_id, restaurant_id, count(DISTINCT id)::int AS count, max(placed_at) AS last_ordered_at,
        (array_agg(dish_name ORDER BY placed_at DESC, id DESC))[1] AS dish_name, max(restaurant_name) AS restaurant_name
      FROM items GROUP BY dish_id, restaurant_id ORDER BY count DESC, last_ordered_at DESC, dish_id, restaurant_id LIMIT 5
    ), restaurant_ranks AS (
      SELECT restaurant_id, max(restaurant_name) AS restaurant_name, count(*)::int AS count, max(placed_at) AS last_ordered_at
      FROM placed GROUP BY restaurant_id ORDER BY count DESC, last_ordered_at DESC, restaurant_id LIMIT 3
    ), cuisine_ranks AS (
      SELECT cuisine, count(*)::int AS count, max(placed_at) AS last_ordered_at FROM placed GROUP BY cuisine
      ORDER BY count DESC, last_ordered_at DESC, cuisine LIMIT 3
    ) SELECT ${userId}::uuid AS user_id,
      (SELECT (count(*) + count(*) FILTER (WHERE status = 'CANCELLED'))::int FROM history) AS source_version,
      (SELECT count(*)::int FROM placed) AS based_on_orders,
      jsonb_build_object(
        'topDishes', COALESCE((SELECT jsonb_agg(jsonb_build_object('dishId', dish_id, 'dishName', dish_name,
          'restaurantId', restaurant_id, 'restaurantName', restaurant_name, 'count', count, 'lastOrderedAt', last_ordered_at)
          ORDER BY count DESC, last_ordered_at DESC, dish_id, restaurant_id) FROM dish_ranks), '[]'::jsonb),
        'topRestaurants', COALESCE((SELECT jsonb_agg(jsonb_build_object('restaurantId', restaurant_id,
          'restaurantName', restaurant_name, 'count', count) ORDER BY count DESC, last_ordered_at DESC, restaurant_id) FROM restaurant_ranks), '[]'::jsonb),
        'topCuisines', COALESCE((SELECT jsonb_agg(jsonb_build_object('cuisine', cuisine, 'count', count)
          ORDER BY count DESC, last_ordered_at DESC, cuisine) FROM cuisine_ranks), '[]'::jsonb),
        'avgItemPrice', (SELECT round(sum(unit_price::numeric * quantity) / nullif(sum(quantity), 0)) FROM items)
      ) AS summary`;
}

export async function refreshTasteProfile(userId: string) {
  await getDb().execute(sql`
    INSERT INTO ${userTasteProfiles} (user_id, source_version, based_on_orders, summary)
    SELECT * FROM (${tasteSnapshot(userId)}) snapshot WHERE source_version > 0
    ON CONFLICT (user_id) DO UPDATE SET source_version = excluded.source_version,
      based_on_orders = excluded.based_on_orders, summary = excluded.summary
    WHERE ${userTasteProfiles.sourceVersion} <= excluded.source_version
  `);
}

export async function getPersonalizedRecommendations(userId: string, options: {
  limit?: 3 | 5; excludedAllergens?: string[]; maxEtaMinutes?: number; maxPrice?: number;
} = {}) {
  const db = getDb();
  const [stored] = await db.select({
    summary: userTasteProfiles.summary, basedOnOrders: userTasteProfiles.basedOnOrders,
    current: sql<boolean>`${userTasteProfiles.sourceVersion} = (SELECT count(*) + count(*) FILTER (WHERE status = 'CANCELLED')
      FROM ${orders} WHERE user_id = ${userId}::uuid)`,
  }).from(userTasteProfiles).where(eq(userTasteProfiles.userId, userId));
  // Older accounts and an interrupted post-placement refresh still work without writing from the tool.
  const snapshot = stored?.current ? stored : await db.execute<{ summary: TasteProfile; based_on_orders: number }>(tasteSnapshot(userId))
    .then(({ rows: [row] }) => ({ summary: row.summary, basedOnOrders: row.based_on_orders }));
  const candidates = snapshot.summary.topDishes.map(({ dishId, restaurantId, dishName, count }) => ({
    dishId, restaurantId, memoryReason: `Because you ordered ${dishName} ${count}×`,
  }));
  const recommendations = await verifyDishCards(userId, candidates, options, options.limit ?? 5);
  return { recommendations, coldStart: snapshot.basedOnOrders === 0 };
}
