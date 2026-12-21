import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

type Row = Record<string, unknown>;

// Resolve from this file so execution does not depend on the caller's cwd.
const dataRoot = join(import.meta.dirname, '..', 'data');
const names = ['restaurants', 'dishes', 'intents'];
const dataDir = names.every((name) => existsSync(join(dataRoot, `${name}.json`)))
  ? dataRoot
  : join(dataRoot, 'twiggy_genie_v1');

function readRows(name: string): Row[] {
  const path = join(dataDir, `${name}.json`);
  const value: unknown = JSON.parse(readFileSync(path, 'utf8'));
  if (!Array.isArray(value) || !value.every((row: unknown) =>
    typeof row === 'object' && row !== null && !Array.isArray(row))) {
    throw new Error(`${path}: expected an array of objects`);
  }
  return value as Row[];
}

function unique(values: unknown[]): string {
  return JSON.stringify([...new Set(values.map((value) => JSON.stringify(value) ?? '<missing>'))]
    .sort().map((value) => value === '<missing>' ? value : JSON.parse(value)));
}

function missing(rows: Row[], field: string): string {
  return `null=${rows.filter((row) => row[field] === null).length}, missing=${rows.filter((row) => row[field] === undefined).length}`;
}

function range(rows: Row[], field: string): string {
  const values = rows.map((row) => row[field]);
  const numbers = values.filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
  const invalid = values.length - numbers.length;
  if (numbers.length === 0) return `no finite numbers; invalid/missing=${invalid}`;
  return `min=${Math.min(...numbers)}, max=${Math.max(...numbers)}, non-integers=${numbers.filter((value) => !Number.isInteger(value)).length}, invalid/missing=${invalid}`;
}

function main(): void {
  const restaurants = readRows('restaurants');
  const dishes = readRows('dishes');
  const intents = readRows('intents');

  console.log('1. Counts');
  console.log(`restaurants=${restaurants.length}, dishes=${dishes.length}, intents=${intents.length}`);
  console.log('\n2. Restaurant locations and cuisines');
  console.log(`city: ${unique(restaurants.map((row) => row.city))}`);
  console.log(`cuisine: ${unique(restaurants.map((row) => row.cuisine))}`);

  console.log('\n3. Opening hours');
  console.log(`open_hours values: ${unique(restaurants.map((row) => row.open_hours))}`);
  console.log(`open_hours: ${missing(restaurants, 'open_hours')}, empty=${restaurants.filter((row) => typeof row.open_hours === 'string' && row.open_hours.trim() === '').length}`);
  const formats = restaurants.map((row) => {
    if (typeof row.open_hours !== 'string') return typeof row.open_hours;
    return /^\d{2}:\d{2}-\d{2}:\d{2}$/.test(row.open_hours) ? 'HH:mm-HH:mm' : 'other string';
  });
  console.log(`open_hours formats: ${unique(formats)}`);
  console.log(`is_open: true=${restaurants.filter((row) => row.is_open === true).length}, false=${restaurants.filter((row) => row.is_open === false).length}, other/missing=${restaurants.filter((row) => typeof row.is_open !== 'boolean').length}`);

  console.log('\n4. Dish values and missing fields');
  console.log(`veg_type: ${unique(dishes.map((row) => row.veg_type))}`);
  const allergens = dishes.flatMap((row) => Array.isArray(row.allergens) ? row.allergens : [row.allergens]);
  console.log(`allergens (trimmed, lowercase): ${unique(allergens.filter((value): value is string => typeof value === 'string').map((value) => value.trim().toLowerCase()))}`);
  console.log(`allergens: ${missing(dishes, 'allergens')}, non-array=${dishes.filter((row) => !Array.isArray(row.allergens)).length}, non-string entries=${allergens.filter((value) => typeof value !== 'string').length}`);
  for (const field of ['prep_minutes', 'price', 'jain_friendly', 'spice_level']) {
    console.log(`dishes.${field}: ${missing(dishes, field)}`);
  }
  for (const field of ['lat', 'lng']) {
    console.log(`restaurants.${field}: ${missing(restaurants, field)}`);
  }

  console.log('\n5. Numeric ranges');
  console.log(`price (rupees per dataset README): ${range(dishes, 'price')}`);
  console.log(`prep_minutes: ${range(dishes, 'prep_minutes')}`);

  console.log('\n6. Samples');
  const restaurant = restaurants[0];
  console.log(`restaurant: ${JSON.stringify(restaurant ? {
    ...restaurant,
    description: typeof restaurant.description === 'string' ? restaurant.description.slice(0, 80) : restaurant.description,
  } : null)}`);
  console.log(`dish: ${JSON.stringify(dishes[0] ?? null)}`);
  console.log(`intent: ${JSON.stringify(intents[0] ?? null)}`);
}

try {
  main();
} catch (error: unknown) {
  console.error(`Dataset inspection failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
