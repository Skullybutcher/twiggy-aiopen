import { NextResponse } from 'next/server';
import { ZodError } from 'zod';
import { clientIp, rateLimit } from '@/lib/rate-limit';
import { provisionEvalUser } from '@/services/tokens';

export async function POST(request: Request): Promise<Response> {
  try {
    const limited = rateLimit('eval', clientIp(request));
    if (limited) return limited;
    const result = await provisionEvalUser(await request.json());
    return NextResponse.json(result, { status: 201 });
  } catch (error: unknown) {
    if (error instanceof ZodError || error instanceof SyntaxError) {
      return NextResponse.json({ error: 'Invalid input' }, { status: 400 });
    }
    return NextResponse.json({ error: 'Eval provisioning unavailable' }, { status: 500 });
  }
}
