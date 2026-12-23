import { getSearchUserId } from '@/services/search';
import { getSuggestions } from '@/services/suggestions';

export async function GET(request: Request) {
  const headers = { 'Cache-Control': 'no-store' };
  try {
    const userId = await getSearchUserId(request);
    if (!userId) return Response.json({ error: 'Unauthorized' }, { status: 401, headers });
    return Response.json(await getSuggestions(userId), { headers });
  } catch {
    return Response.json({ error: 'Suggestions unavailable' }, { status: 503, headers });
  }
}
