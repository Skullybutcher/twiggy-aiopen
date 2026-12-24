import { asc, inArray } from 'drizzle-orm';
import { getDb } from '@/db';
import { dishes, restaurants } from '@/db/schema';
import { sanitizeCatalogText } from '@/domain/guardrails';

const tokens = (value: string): string[] => value.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const includesTokens = (name: string, query: string[]) => {
  const words = new Set(tokens(name));
  return query.length > 0 && query.every((word) => words.has(word));
};

export type NamedOrderMatch =
  | { dishId: string }
  | { message: string };

export async function resolveNamedOrder(city: string | null, restaurantQuery: string, dishQuery: string): Promise<NamedOrderMatch> {
  const restaurantWords = tokens(restaurantQuery);
  const dishWords = tokens(dishQuery);
  const db = getDb();
  const catalog = await db.select({
    id: restaurants.id, name: restaurants.name, city: restaurants.city, isOpen: restaurants.isOpen,
  }).from(restaurants).orderBy(asc(restaurants.id));
  const matches = catalog.filter((row) => includesTokens(row.name, restaurantWords) || row.id.toLowerCase() === restaurantQuery.toLowerCase());
  const exact = matches.filter((row) => tokens(row.name).join(' ') === restaurantWords.join(' ') ||
    row.id.toLowerCase() === restaurantQuery.toLowerCase());
  const named = exact.length ? exact : matches;
  if (!named.length) return { message: 'I couldn’t find that restaurant. Check its name and try again.' };

  const local = named.filter((row) => !city || row.city.toLowerCase() === city.toLowerCase());
  const name = sanitizeCatalogText(named[0].name);
  if (!local.length) return { message: name + ' is in ' + sanitizeCatalogText(named[0].city) + ', outside your delivery city (' + sanitizeCatalogText(city ?? '') + ').' };
  const open = local.filter((row) => row.isOpen);
  if (!open.length) return { message: sanitizeCatalogText(local[0].name) + ' is currently closed.' };

  const menu = await db.select({ id: dishes.id, name: dishes.name, vegType: dishes.vegType, rating: dishes.rating })
    .from(dishes)
    .where(inArray(dishes.restaurantId, open.map((row) => row.id)));
  const mustBeVeg = dishWords.includes('veg') && !dishWords.includes('non');
  const eligible = menu.filter((row) => includesTokens(row.name, dishWords) && (!mustBeVeg || row.vegType === 'veg'));
  const score = (dishName: string) => tokens(dishName).sort().join(' ') === [...dishWords].sort().join(' ') ? 1 : 0;
  eligible.sort((a, b) => score(b.name) - score(a.name) || b.rating - a.rating || a.id.localeCompare(b.id));
  return eligible[0] ? { dishId: eligible[0].id } : { message: 'I couldn’t find that dish on the open menu for that restaurant.' };
}
