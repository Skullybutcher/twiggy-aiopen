import { getSearchUserId } from '@/services/search';
import { getSuggestions } from '@/services/suggestions';
import { getIstMealSlot } from '@/domain/meal-slot';

export async function GET(request: Request) {
  const headers = { 'Cache-Control': 'no-store' };
  try {
    const userId = await getSearchUserId(request);
    if (!userId) return Response.json({ error: 'Unauthorized' }, { status: 401, headers });
    const meal = getIstMealSlot();
    const prompts = [
      { label: `Kuch light ${meal.label}`, text: `Kuch light ${meal.label} suggest karo under ₹300` },
      { label: meal.keywords[0], text: `Show me ${meal.keywords[0]} under ₹300` },
    ];
    return Response.json({ ...await getSuggestions(userId), prompts }, { headers });
  } catch {
    return Response.json({ error: 'Suggestions unavailable' }, { status: 503, headers });
  }
}
