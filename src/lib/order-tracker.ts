import { z } from 'zod';
import { ORDER_PROGRESSION } from '@/domain/lifecycle';
import type { getOrder } from '@/services/orders';

export const orderTracker = z.object({
  orderId: z.uuid(),
  status: z.enum([...ORDER_PROGRESSION, 'CANCELLED']),
  updatedAt: z.iso.datetime(),
  eta: z.number().int().nonnegative(),
  restaurantName: z.string(),
  itemsSummary: z.string(),
  total: z.number().int().nonnegative(),
});
export type OrderTracker = z.infer<typeof orderTracker>;

export function trackerSnapshot(order: Awaited<ReturnType<typeof getOrder>>): OrderTracker {
  return {
    orderId: order.id, status: order.status, updatedAt: (order.timeline.at(-1)?.at ?? order.placedAt).toISOString(),
    eta: order.etaRemainingMinutes, restaurantName: order.restaurantName, total: order.total,
    itemsSummary: order.items.map(({ quantity, name }) => `${quantity} × ${name}`).join(', '),
  };
}
