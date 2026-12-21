import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { loadEnvFile } from 'node:process';
import { pathToFileURL } from 'node:url';
import { neon } from '@neondatabase/serverless';
import { count, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/neon-http';
import { z } from 'zod';
import type * as Schema from './schema';

const synonyms = new Map([
  ['groundnut', 'peanut'], ['groundnuts', 'peanut'], ['peanuts', 'peanut'],
  ['tree nuts', 'tree_nut'], ['nuts', 'tree_nut'],
  ['milk', 'dairy'], ['lactose', 'dairy'], ['wheat', 'gluten'],
  ['eggs', 'egg'], ['soya', 'soy'],
]);

export function normalizeAllergens(raw: string[]): string[] {
  return [...new Set(raw.map((value) => {
    const normalized = value.trim().toLowerCase();
    return synonyms.get(normalized) ?? normalized;
  }))];
}

const restaurantSchema = z.object({
  id: z.string().regex(/^R\d{3}$/),
  name: z.string().min(1),
  city: z.string().min(1),
  cuisine: z.string().min(1),
  description: z.string(),
  lat: z.number(),
  lng: z.number(),
  rating: z.number(),
  open_hours: z.string().min(1),
  is_open: z.boolean(),
  price_band: z.number().int(),
});

const dishSchema = z.object({
  id: z.string().regex(/^D\d{4}$/),
  restaurant_id: z.string().regex(/^R\d{3}$/),
  name: z.string().min(1),
  price: z.number().int().positive().max(2147483647),
  veg_type: z.enum(['veg', 'egg', 'nonveg']),
  jain_friendly: z.boolean(),
  spice_level: z.number().int(),
  allergens: z.array(z.string().trim().min(1)),
  prep_minutes: z.number().int(),
  rating: z.number(),
});

function readDataset<T>(path: string, schema: z.ZodType<T>): T {
  const value: unknown = JSON.parse(readFileSync(path, 'utf8'));
  return schema.parse(value);
}

async function seed(): Promise<void> {
  const root = resolve(import.meta.dirname, '../..');
  if (!process.env.DATABASE_URL) {
    const envPath = ['.env.local', '.env'].map((name) => join(root, name))
      .find((path) => existsSync(path));
    if (envPath) loadEnvFile(envPath);
  }
  if (!process.env.DATABASE_URL) throw new Error('Missing DATABASE_URL');

  const dataRoot = join(root, 'data');
  const dataDir = ['restaurants', 'dishes'].every((name) => existsSync(join(dataRoot, `${name}.json`)))
    ? dataRoot : join(dataRoot, 'twiggy_genie_v1');
  // Validate both files and references before making any database changes.
  const restaurantData = readDataset(join(dataDir, 'restaurants.json'), z.array(restaurantSchema).min(1));
  const dishData = readDataset(join(dataDir, 'dishes.json'), z.array(dishSchema).min(1));
  const restaurantIds = new Set(restaurantData.map((row) => row.id));
  if (restaurantIds.size !== restaurantData.length || new Set(dishData.map((row) => row.id)).size !== dishData.length) {
    throw new Error('Duplicate IDs in dataset');
  }
  if (dishData.some((row) => !restaurantIds.has(row.restaurant_id))) {
    throw new Error('Dish references unknown restaurant');
  }

  // Node's type stripping requires explicit extensions; the type-only import
  // above keeps this runtime URL import checked without changing tsconfig.
  const { restaurants, dishes } = await import(new URL('./schema.ts', import.meta.url).href) as typeof Schema;
  const db = drizzle({ client: neon(process.env.DATABASE_URL) });
  await db.insert(restaurants).values(restaurantData.map((row) => ({
    id: row.id, name: row.name, city: row.city, cuisine: row.cuisine,
    descriptionRaw: row.description, lat: row.lat, lng: row.lng, rating: row.rating,
    openHours: row.open_hours, isOpen: row.is_open, priceBand: row.price_band,
  }))).onConflictDoUpdate({
    target: restaurants.id,
    set: {
      name: sql`excluded.name`, city: sql`excluded.city`, cuisine: sql`excluded.cuisine`,
      descriptionRaw: sql`excluded.description_raw`, lat: sql`excluded.lat`, lng: sql`excluded.lng`,
      rating: sql`excluded.rating`, openHours: sql`excluded.open_hours`,
      isOpen: sql`excluded.is_open`, priceBand: sql`excluded.price_band`,
    },
  });

  for (let offset = 0; offset < dishData.length; offset += 250) {
    await db.insert(dishes).values(dishData.slice(offset, offset + 250).map((row) => ({
      id: row.id, restaurantId: row.restaurant_id, name: row.name, price: row.price,
      vegType: row.veg_type, jainFriendly: row.jain_friendly, spiceLevel: row.spice_level,
      allergens: normalizeAllergens(row.allergens), prepMinutes: row.prep_minutes, rating: row.rating,
    }))).onConflictDoUpdate({
      target: dishes.id,
      set: {
        restaurantId: sql`excluded.restaurant_id`, name: sql`excluded.name`, price: sql`excluded.price`,
        vegType: sql`excluded.veg_type`, jainFriendly: sql`excluded.jain_friendly`,
        spiceLevel: sql`excluded.spice_level`, allergens: sql`excluded.allergens`,
        prepMinutes: sql`excluded.prep_minutes`, rating: sql`excluded.rating`,
      },
    });
  }

  const [restaurantCount] = await db.select({ total: count() }).from(restaurants);
  const [dishCount] = await db.select({ total: count() }).from(dishes);
  console.log(`restaurants=${restaurantCount.total}, dishes=${dishCount.total}`);
}

// Importing the normalization helper never loads credentials or writes data.
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  seed().catch(() => {
    // Database errors may contain credentials, SQL parameters, or raw descriptions.
    console.error('Dataset seed failed. Check the dataset, DATABASE_URL, and database connectivity. Details suppressed.');
    process.exitCode = 1;
  });
}
