import { and, desc, eq, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import { getDb } from '@/db';
import { dishes, orderItems, orders, restaurants } from '@/db/schema';
import type { SessionConstraints } from '@/domain/approval';
import { calculateEtaMinutes } from '@/domain/eta';
import { checkDishGuardrails, sanitizeCatalogText } from '@/domain/guardrails';
import { isRestaurantOpen } from '@/domain/hours';
import { cityCentres, cityInput, dietInput, getProfile } from '@/services/profile';

const dishType = z.enum(['veg', 'egg', 'nonveg']);

export async function getSuggestions(userId: string, constraints?: SessionConstraints) {
  const db = getDb();
  const ownedOrders = and(eq(orders.userId, userId), ne(orders.status, 'CANCELLED'));
  const frequency = sql<number>`count(distinct ${orders.id})`.mapWith(Number);
  const recency = sql<Date>`max(${orders.placedAt})`.mapWith(orders.placedAt);
  const [profile, basedOnOrders, candidates] = await Promise.all([
    getProfile(userId),
    db.$count(orders, ownedOrders),
    db.select({
      dishId: dishes.id, dishName: dishes.name, price: dishes.price, vegType: dishes.vegType,
      jainFriendly: dishes.jainFriendly, allergens: dishes.allergens, prepMinutes: dishes.prepMinutes,
      restaurantId: restaurants.id, restaurantName: restaurants.name, city: restaurants.city,
      isOpen: restaurants.isOpen, lat: restaurants.lat, lng: restaurants.lng,
      timesOrdered: frequency, lastOrderedAt: recency,
    }).from(orders).innerJoin(orderItems, eq(orderItems.orderId, orders.id))
      .innerJoin(dishes, eq(dishes.id, orderItems.dishId))
      .innerJoin(restaurants, and(eq(restaurants.id, dishes.restaurantId), eq(restaurants.id, orders.restaurantId)))
      .where(ownedOrders).groupBy(dishes.id, restaurants.id)
      .orderBy(desc(frequency), desc(recency), dishes.id),
  ]);
  const city = cityInput.safeParse(profile.city);
  const location = profile.lat !== null && profile.lng !== null ? { lat: profile.lat, lng: profile.lng }
    : city.success ? cityCentres[city.data] : null;
  const diet = dietInput.parse(profile.diet);
  const suggestions = [];
  for (const candidate of candidates) {
    const etaMinutes = constraints?.maxEtaMinutes != null && location
      ? calculateEtaMinutes({ prepMinutes: candidate.prepMinutes, from: candidate, to: location }).etaMinutes
      : null;
    const result = checkDishGuardrails({
      user: { diet, allergens: profile.allergens, defaultBudget: profile.defaultBudget },
      userCity: profile.city, restaurantCity: candidate.city,
      constraints: { extraAllergens: constraints?.excludedAllergens, maxEtaMinutes: constraints?.maxEtaMinutes },
      cart: { restaurantId: null, currentTotal: 0 },
      dish: {
        id: candidate.dishId, restaurantId: candidate.restaurantId, price: candidate.price,
        vegType: dishType.safeParse(candidate.vegType).data ?? null,
        jainFriendly: candidate.jainFriendly, allergens: candidate.allergens,
      },
      restaurantOpen: isRestaurantOpen(candidate.isOpen), quantity: 1, etaMinutes,
    });
    if (!result.allowed) continue;
    suggestions.push({
      restaurantId: candidate.restaurantId, restaurantName: sanitizeCatalogText(candidate.restaurantName),
      dishId: candidate.dishId, dishName: sanitizeCatalogText(candidate.dishName), price: candidate.price,
      timesOrdered: candidate.timesOrdered, lastOrderedAt: candidate.lastOrderedAt.toISOString(),
      reason: candidate.timesOrdered === 1 ? 'Ordered before' : 'Frequently ordered',
    });
    if (suggestions.length === 5) break;
  }
  return { suggestions, basedOnOrders };
}
