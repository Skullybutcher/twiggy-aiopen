import { describe, expect, it } from 'vitest';
import { resolveNamedOrder } from '@/services/named-order';
import { parseNamedOrder } from '@/agent/genie';
import { getDb } from '@/db';
import { dishes } from '@/db/schema';
import { eq } from 'drizzle-orm';

describe('named catalogue orders', () => {
  it.each([
    'order veg biryani from tiffin express',
    'get me veg biryani at Tiffin Express',
    'add veg biryani from Tiffin Express',
  ])('separates the dish and restaurant in %s', (text) => {
    expect(parseNamedOrder(text)).toEqual({ dishQuery: 'veg biryani', restaurantQuery: expect.stringMatching(/tiffin express/i), quantity: 1 });
  });

  it('finds a non-contiguous dish name at an open matching restaurant', async () => {
    const match = await resolveNamedOrder('Hyderabad', 'tiffin express', 'veg biryani');
    expect(match).toHaveProperty('dishId');
    if (!('dishId' in match)) return;
    const [dish] = await getDb().select().from(dishes).where(eq(dishes.id, match.dishId));
    expect(dish).toMatchObject({ restaurantId: 'R076', vegType: 'veg', name: expect.stringMatching(/veg.*biryani/i) });
  });

  it('explains a restaurant in another city', async () => {
    const match = await resolveNamedOrder('Pune', 'Tiffin Express 76', 'veg biryani');
    expect(match).toEqual({ message: expect.stringContaining('outside your delivery city (Pune)') });
  });

  it('explains a closed restaurant even before dish lookup', async () => {
    expect(await resolveNamedOrder('Hyderabad', 'Urban Junction 52', 'veg biryani'))
      .toEqual({ message: 'Urban Junction 52 is currently closed.' });
  });
});
