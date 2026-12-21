import { catalogErrorResponse, getRestaurantMenu, getSearchUserId, parseMenuQuery } from '@/services/search';

export async function GET(request: Request, context: { params: Promise<{ id: string }> }): Promise<Response> {
  try {
    const userId = await getSearchUserId(request);
    if (!userId) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    const filters = parseMenuQuery(new URL(request.url).searchParams);
    const { id } = await context.params;
    return Response.json(await getRestaurantMenu(userId, id, filters));
  } catch (error: unknown) {
    return catalogErrorResponse(error);
  }
}
