import { NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { z, ZodError } from 'zod';
import { getDb } from '@/db';
import { profiles, users } from '@/db/schema';
import { clientIp, rateLimit } from '@/lib/rate-limit';
import { authenticateBearerToken, evalTokenInput, provisionEvalUser } from '@/services/tokens';

const input = evalTokenInput.partial().extend({
  budgetCap: evalTokenInput.shape.budget.optional(),
  name: z.string().trim().min(1).max(100).optional(),
}).refine(({ budget, budgetCap }) => budget === undefined || budgetCap === undefined || budget === budgetCap);
const noStore = { 'Cache-Control': 'no-store' };

export async function POST(request: Request): Promise<Response> {
  try {
    const limited = rateLimit('eval', clientIp(request));
    if (limited) return limited;
    const { diet, allergens, city, budget, budgetCap, name } = input.parse(await request.json());
    const result = await provisionEvalUser({
      diet: diet ?? 'veg', allergens: allergens ?? [], city: city ?? 'Bengaluru', budget: budgetCap ?? budget ?? 500,
    });
    // The original four-field request is still consumed by clients that parse an exact token-only response.
    if (diet !== undefined && allergens !== undefined && city !== undefined && budget !== undefined &&
        budgetCap === undefined && name === undefined) {
      return NextResponse.json(result, { status: 201, headers: noStore });
    }
    const auth = await authenticateBearerToken(new Request(request.url, {
      headers: { Authorization: `Bearer ${result.token}` },
    }));
    if (!auth) throw new Error('Eval token owner unavailable');
    const [created] = await getDb().select({
      email: users.email, city: profiles.city, diet: profiles.diet,
      allergens: profiles.allergens, budgetCap: profiles.defaultBudget,
    }).from(users).innerJoin(profiles, eq(profiles.userId, users.id)).where(eq(users.id, auth.userId));
    if (!created) throw new Error('Eval profile unavailable');
    const { email, ...profile } = created;
    return NextResponse.json({ ...result, userId: auth.userId, email, profile }, { status: 201, headers: noStore });
  } catch (error: unknown) {
    if (error instanceof ZodError || error instanceof SyntaxError) {
      return NextResponse.json({ error: 'Invalid input' }, { status: 400 });
    }
    return NextResponse.json({ error: 'Eval provisioning unavailable' }, { status: 500 });
  }
}
