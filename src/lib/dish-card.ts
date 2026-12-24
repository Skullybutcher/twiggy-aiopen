import { z } from 'zod';

export const dishCard = z.object({
  dishId: z.string(), name: z.string(), price: z.number().int().positive(),
  vegType: z.enum(['veg', 'egg', 'nonveg']).nullable(),
  restaurantId: z.string(), restaurantName: z.string(), city: z.string(), open: z.literal(true),
  memoryReason: z.string().optional(),
});
export type DishCard = z.infer<typeof dishCard>;

export type DishCandidate = Pick<DishCard, 'dishId' | 'restaurantId' | 'price' | 'memoryReason'>;
