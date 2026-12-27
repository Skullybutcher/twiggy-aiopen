import { rateLimit } from '@/lib/rate-limit';
import { assertSameOrigin } from '@/services/auth';
import { addGroupCartItem, guestItemInput } from '@/services/cart';
import { activeGroup, groupError, groupJson } from '../../group';

export async function POST(request: Request, { params }: { params: Promise<{ token: string }> }) {
  try {
    assertSameOrigin(request);
    const { token } = await params;
    const group = await activeGroup(token);
    const limited = rateLimit('chat', `group-guest:${group.id}`);
    if (limited) return limited;
    const input = guestItemInput.parse(await request.json());
    await addGroupCartItem(group, input);
    return groupJson({ added: true });
  } catch (error) {
    return groupError(error);
  }
}
