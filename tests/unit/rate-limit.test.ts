import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clientIp, rateLimit, resetRateLimitsForTests } from '@/lib/rate-limit';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(0);
  resetRateLimitsForTests();
});

afterEach(() => {
  resetRateLimitsForTests();
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe('request rate limits', () => {
  it.each([['login', 20], ['signup', 20], ['eval', 60], ['chat', 60]] as const)(
    'throttles %s after %i requests and releases a slot as the window slides', async (scope, limit) => {
      expect(rateLimit(scope, 'client')).toBeUndefined();
      vi.setSystemTime(10_000);
      for (let request = 1; request < limit; request++) expect(rateLimit(scope, 'client')).toBeUndefined();
      const blocked = rateLimit(scope, 'client')!;
      expect(blocked.status).toBe(429);
      expect(blocked.headers.get('Retry-After')).toBe('50');
      expect(blocked.headers.get('X-RateLimit-Limit')).toBe(String(limit));
      expect(blocked.headers.get('X-RateLimit-Remaining')).toBe('0');
      expect(blocked.headers.get('X-RateLimit-Reset')).toBe('60');
      expect(await blocked.json()).toEqual({ error: 'Too many requests' });
      expect(rateLimit(scope, 'another-client')).toBeUndefined();

      vi.setSystemTime(60_000);
      expect(rateLimit(scope, 'client')).toBeUndefined();
      expect(rateLimit(scope, 'client')?.headers.get('Retry-After')).toBe('10');
    },
  );

  it('isolates endpoints and clears counters for tests', () => {
    for (let request = 0; request < 20; request++) rateLimit('login', 'client');
    expect(rateLimit('login', 'client')?.status).toBe(429);
    expect(rateLimit('signup', 'client')).toBeUndefined();
    resetRateLimitsForTests();
    expect(rateLimit('login', 'client')).toBeUndefined();
  });

  it('only trusts a valid platform-provided IP on Vercel', () => {
    const request = new Request('https://twiggy.example', {
      headers: { 'x-vercel-forwarded-for': '2001:db8::1', 'x-forwarded-for': '192.0.2.1' },
    });
    vi.stubEnv('VERCEL', '1');
    expect(clientIp(request)).toBe('2001:db8::1');
    expect(clientIp(new Request('https://twiggy.example', { headers: { 'x-vercel-forwarded-for': 'invalid' } }))).toBe('unknown');
    vi.stubEnv('VERCEL', undefined);
    expect(clientIp(request)).toBe('unknown');
  });
});
