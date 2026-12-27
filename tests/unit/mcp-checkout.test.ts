import type { McpServer } from '@modelcontextprotocol/server';
import { afterEach, expect, it, vi } from 'vitest';
import { registerTools } from '@/mcp/tools';

vi.mock('@/mcp/auth', () => ({ getMcpAuth: () => ({ userId: 'fixture' }) }));
vi.mock('@/services/cart', async importOriginal => ({
  ...await importOriginal<typeof import('@/services/cart')>(),
  setCartItem: async () => ({
    cartId: null, version: 1, restaurant: null, items: [], total: 0, budgetCap: null,
    etaMinutes: null, excludedAllergens: [], maxEtaMinutes: null, warnings: [], requiresHighValueAck: false,
  }),
}));

afterEach(() => vi.unstubAllEnvs());

it('uses the configured app origin before Vercel and the public fallback', async () => {
  const registerTool = vi.fn<McpServer['registerTool']>();
  registerTools({ registerTool, server: { use: vi.fn() } } as unknown as McpServer);
  const add = registerTool.mock.calls.find(([name]) => name === 'add_to_cart')?.[2];
  if (!add) throw new Error('add_to_cart did not register');
  vi.stubEnv('VERCEL_PROJECT_PRODUCTION_URL', 'twiggy-test.vercel.app');
  vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://staging.example.com/prefix');
  const call = () => Reflect.apply(add, null, [{ dish_id: 'D0001', quantity: 1 }, {}]);
  expect(await call()).toMatchObject({ structuredContent: { checkoutUrl: 'https://staging.example.com/chat' } });
  vi.stubEnv('NEXT_PUBLIC_APP_URL', 'javascript:alert(1)');
  expect(await call()).toMatchObject({ structuredContent: { checkoutUrl: 'https://twiggy-test.vercel.app/chat' } });
  vi.stubEnv('VERCEL_PROJECT_PRODUCTION_URL', undefined);
  expect(await call()).toMatchObject({ structuredContent: { checkoutUrl: 'https://twiggy-aiopen.vercel.app/chat' } });
});
