import { catalogErrorResponse, getSearchUserId, parseSearchQuery, searchRestaurants } from '@/services/search';

export async function GET(request: Request): Promise<Response> {
  try {
    const userId = await getSearchUserId(request);
    if (!userId) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    const filters = parseSearchQuery(new URL(request.url).searchParams);
    return Response.json(await searchRestaurants(userId, filters));
  } catch (error: unknown) {
    return catalogErrorResponse(error);
  }
}
