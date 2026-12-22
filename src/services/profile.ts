import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { getDb } from '@/db';
import { profiles } from '@/db/schema';
import { normalizeAllergens } from '@/domain/guardrails';

export const cityCentres = {
  Bengaluru: { lat: 12.9716, lng: 77.5946 },
  Mumbai: { lat: 19.0760, lng: 72.8777 },
  Delhi: { lat: 28.6139, lng: 77.2090 },
  Hyderabad: { lat: 17.3850, lng: 78.4867 },
  Chennai: { lat: 13.0827, lng: 80.2707 },
  Pune: { lat: 18.5204, lng: 73.8567 },
} as const;

export const cityInput = z.string().trim().transform((value, context) => {
  const normalized = value.toLowerCase();
  if (normalized === 'bangalore') return 'Bengaluru';
  const city = (Object.keys(cityCentres) as (keyof typeof cityCentres)[])
    .find((name) => name.toLowerCase() === normalized);
  if (!city) {
    context.addIssue({ code: 'custom', message: 'Unsupported city' });
    return z.NEVER;
  }
  return city;
});
export const dietInput = z.enum(['veg', 'jain', 'eggetarian', 'nonveg']);
export const allergensInput = z.array(z.string().trim().min(1)).transform(normalizeAllergens);

export const profileUpdateInput = z.strictObject({
  address: z.string().trim().max(200).optional(),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
  city: cityInput.optional(),
  diet: dietInput.optional(),
  allergens: allergensInput.optional(),
  default_budget: z.number().int().min(50).max(50000).optional(),
});

export class ProfileNotFoundError extends Error {
  constructor() { super('Profile not found'); }
}

export async function getProfile(userId: string) {
  const [profile] = await getDb().select().from(profiles).where(eq(profiles.userId, userId)).limit(1);
  if (!profile) throw new ProfileNotFoundError();
  return profile;
}

export async function updateProfile(userId: string, input: unknown) {
  const parsed = profileUpdateInput.parse(input);
  const current = await getProfile(userId);
  const { default_budget: defaultBudget, ...fields } = parsed;
  const changes: Partial<typeof profiles.$inferInsert> = { ...fields };
  if (defaultBudget !== undefined) changes.defaultBudget = defaultBudget;
  if (parsed.city && parsed.city !== current.city) {
    const centre = cityCentres[parsed.city];
    changes.lat = parsed.lat ?? centre.lat;
    changes.lng = parsed.lng ?? centre.lng;
  }
  if (Object.keys(changes).length === 0) return current;
  const [profile] = await getDb().update(profiles).set(changes)
    .where(eq(profiles.userId, userId)).returning();
  if (!profile) throw new ProfileNotFoundError();
  return profile;
}
