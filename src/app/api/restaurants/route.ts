import { catalogErrorResponse, getSearchUserId, parseSearchQuery, searchRestaurants } from '@/services/search';
import { and, eq, isNull, or, sql } from 'drizzle-orm';
import { getDb } from '@/db';
import { profiles, restaurants } from '@/db/schema';
import { extractCuisines } from '@/components/restaurants/cuisines';

export async function GET(request: Request): Promise<Response> {
  try {
    const userId = await getSearchUserId(request);
    if (!userId) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    // The shared parser validates spice bounds and the cursor for the current filters.
    const filters = parseSearchQuery(new URL(request.url).searchParams);
    const [results, cuisines] = await Promise.all([
      searchRestaurants(userId, filters),
      getDb().selectDistinct({ cuisine: restaurants.cuisine }).from(restaurants)
        .innerJoin(profiles, and(eq(profiles.userId, userId), or(
          isNull(profiles.city), sql`lower(${restaurants.city}) = lower(${profiles.city})`,
        ))),
    ]);
    return Response.json({ ...results, availableCuisines: extractCuisines(cuisines) });
  } catch (error: unknown) {
    return catalogErrorResponse(error);
  }
}
