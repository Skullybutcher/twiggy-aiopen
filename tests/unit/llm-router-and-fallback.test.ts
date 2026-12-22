import { describe, expect, it, vi } from 'vitest';
import { parseFallbackIntent, runGenieTurn } from '@/agent/genie';
import { routeLlm } from '@/agent/llm-router';
import { genieToolNames, getGenieLlmTools, injectConstraints } from '@/agent/mcp-bridge';

describe('free provider routing', () => {
  it('tries Gemini, then Groq after a rate limit', async () => {
    const attempt = vi.fn().mockRejectedValueOnce({ statusCode: 429 }).mockResolvedValueOnce('Groq response');
    expect(await routeLlm(attempt, { GEMINI_API_KEY: 'fake-key-a', GROQ_API_KEY: 'fake-key-b' }))
      .toEqual({ provider: 'groq', output: 'Groq response' });
    expect(attempt.mock.calls.map(([provider]) => provider)).toEqual(['gemini', 'groq']);
  });

  it('skips missing credentials and uses the offline fallback after failure', async () => {
    const attempt = vi.fn().mockRejectedValue(new Error('provider unavailable'));
    expect(await routeLlm(attempt, { GROQ_API_KEY: 'fake-key' })).toEqual({ provider: 'fallback' });
    expect(attempt.mock.calls.map(([provider]) => provider)).toEqual(['groq']);
    attempt.mockClear();
    expect(await routeLlm(attempt, {})).toEqual({ provider: 'fallback' });
    expect(attempt).not.toHaveBeenCalled();
  });

  it('does not execute a completed cart mutation again when the next hosted call fails', async () => {
    vi.stubEnv('GEMINI_API_KEY', 'fake-gemini-key');
    vi.stubEnv('GROQ_API_KEY', 'fake-groq-key');
    const groqRequests: string[] = [];
    const providerFetch = vi.fn(async (input: string | URL | Request, options?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.hostname === 'generativelanguage.googleapis.com') {
        return Response.json({ error: { message: 'rate limit', code: 429, status: 'RESOURCE_EXHAUSTED' } }, { status: 429 });
      }
      expect(url.hostname).toBe('api.groq.com');
      groqRequests.push(String(options?.body));
      if (groqRequests.length > 1) return Response.json({ error: { message: 'unavailable' } }, { status: 503 });
      return Response.json({
        id: 'test-request', model: 'openai/gpt-oss-20b', created: 1, object: 'chat.completion',
        choices: [{ index: 0, finish_reason: 'tool_calls', message: {
          role: 'assistant', content: null,
          tool_calls: [{ id: 'tool-call-1', type: 'function', function: {
            name: 'add_to_cart', arguments: JSON.stringify({ dish_id: 'D0003', quantity: 1 }),
          } }],
        } }],
        usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
      });
    });
    vi.stubGlobal('fetch', providerFetch);
    const current = {
      items: [{ dishId: 'D0003', name: 'Seeded dish', quantity: 1, subtotal: 343, unitPrice: 343, prepMinutes: 10 }],
      total: 343, etaMinutes: 10, warnings: [],
    };
    const call = vi.fn().mockResolvedValue({ ok: true, output: current });
    try {
      const result = await runGenieTurn({
        message: 'add D0003', history: [], allowHosted: true,
        bridge: {
          listTools: async () => genieToolNames.map((name) => ({ name, description: name, inputSchema: { type: 'object' } })),
          call, close: async () => {},
        },
        constraints: { excludedAllergens: [], maxEtaMinutes: null },
        emitTrace: () => {}, emitCart: () => {}, onPreview: async () => {},
      });
      expect(result).toMatchObject({ provider: 'groq', text: expect.stringContaining('₹343') });
      expect(groqRequests).toHaveLength(2);
      expect(groqRequests[1]).toContain('tool-call-1');
      expect(call.mock.calls.map(([name]) => name)).toEqual(['view_cart', 'add_to_cart']);
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });
});

describe('Genie model tools and offline commands', () => {
  it('exposes exactly seven MCP tools, even when discovery advertises placement', async () => {
    const names = [
      'search_restaurants', 'get_menu', 'add_to_cart', 'view_cart',
      'preview_order', 'track_order', 'cancel_order',
    ];
    const listTools = async () => [...names, 'place_order'].map((name) => ({
      name, description: name, inputSchema: { type: 'object', properties: {} },
    }));
    expect(Object.keys(await getGenieLlmTools({ listTools })).sort()).toEqual([...names].sort());
  });

  const orderId = 'c247d4e2-59b1-4aef-a74a-9ddaf9581d89';
  it.each([
    ['search spicy under 300', 'search_restaurants'],
    ['menu R001', 'get_menu'],
    ['add D0003 x2', 'add_to_cart'],
    ['cart', 'view_cart'],
    ['preview', 'preview_order'],
    [`track ${orderId}`, 'track_order'],
    [`cancel ${orderId}`, 'cancel_order'],
  ])('maps %j to %s', (text, tool) => expect(parseFallbackIntent(text)?.tool).toBe(tool));

  it('keeps quantities, budgets, and explicit cart replacement distinct', () => {
    expect(parseFallbackIntent('add D0003 x2, replace cart, budget ₹900')).toEqual({
      tool: 'add_to_cart', args: { dish_id: 'D0003', quantity: 2, replace_cart: true, max_total: 900 },
    });
    expect(parseFallbackIntent('place order')).toBeNull();
    expect(parseFallbackIntent('yes, add D0003')?.tool).not.toBe('place_order');
  });

  it('injects both saved constraints even when replacing a cart with looser arguments', () => {
    expect(injectConstraints('add_to_cart', {
      dish_id: 'D0003', quantity: 1, replace_cart: true, exclude_allergens: ['soya'], max_eta_minutes: 40,
    }, { excludedAllergens: ['peanut'], maxEtaMinutes: 25 })).toEqual({
      dish_id: 'D0003', quantity: 1, replace_cart: true, exclude_allergens: ['peanut', 'soy'], max_eta_minutes: 25,
    });
  });
});
