import { isIP } from 'node:net';

const windowMs = 60_000;
const limits = { login: 20, signup: 20, eval: 60, chat: 60, demo: 10 };
type Scope = keyof typeof limits;

// Each serverless instance has its own counters. Use Upstash or Redis for strict
// enforcement across instances.
const buckets = new Map<string, number[]>();
let nextCleanupAt = 0;

export function clientIp(request: Request): string {
  // Vercel supplies this header. Direct requests share a fallback bucket so
  // user-supplied forwarding headers cannot create new buckets.
  const ip = process.env.VERCEL === '1' ? request.headers.get('x-vercel-forwarded-for')?.trim() : undefined;
  return ip && isIP(ip) ? ip : 'unknown';
}

export function rateLimit(scope: Scope, client: string): Response | undefined {
  const now = Date.now();
  const cutoff = now - windowMs;
  if (now >= nextCleanupAt) {
    for (const [key, timestamps] of buckets) {
      if (timestamps[timestamps.length - 1] <= cutoff) buckets.delete(key);
    }
    nextCleanupAt = now + windowMs;
  }

  const key = `${scope}:${client}`;
  const timestamps = (buckets.get(key) ?? []).filter((timestamp) => timestamp > cutoff);
  const limit = limits[scope];
  if (timestamps.length < limit) {
    timestamps.push(now);
    buckets.set(key, timestamps);
    return;
  }

  const resetAt = timestamps[0] + windowMs;
  return Response.json({ error: 'Too many requests' }, {
    status: 429,
    headers: {
      'Cache-Control': 'no-store',
      'Retry-After': String(Math.ceil((resetAt - now) / 1000)),
      'X-RateLimit-Limit': String(limit),
      'X-RateLimit-Remaining': '0',
      'X-RateLimit-Reset': String(Math.ceil(resetAt / 1000)),
    },
  });
}

export function resetRateLimitsForTests(): void {
  buckets.clear();
  nextCleanupAt = 0;
}
