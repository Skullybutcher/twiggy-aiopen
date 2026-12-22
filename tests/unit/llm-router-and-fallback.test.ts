import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseFallbackIntent, runGenieTurn } from '@/agent/genie';
import { generateGenieStep, routeLlm } from '@/agent/llm-router';
import { genieToolNames, getGenieLlmTools, injectConstraints } from '@/agent/mcp-bridge';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('free provider routing', () => {
  it('tries Gemini, then Groq after a rate limit', async () => {
    const attempt = vi.fn().mockRejectedValueOnce({ statusCode: 429 }).mockResolvedValueOnce('Groq response');
    expect(await routeLlm(attempt, { GEMINI_API_KEY: 'fake-key-a', GROQ_API_KEY: 'fake-key-b' }))
      .toEqual({ provider: 'groq', output: 'Groq response', fallbackReason: 'Gemini rate-limited (429)' });
    expect(attempt.mock.calls.map(([provider]) => provider)).toEqual(['gemini', 'groq']);
  });

  it('skips missing credentials and uses the offline fallback after failure', async () => {
    const attempt = vi.fn().mockRejectedValue(Object.assign(new Error('request authorization: fake-key'), {
      statusCode: 400, responseBody: 'fake-key',
    }));
    const routed = await routeLlm(attempt, { GROQ_API_KEY: 'fake-key' });
    expect(routed).toEqual({ provider: 'fallback', fallbackReason: 'Gemini key missing · Groq error (400)' });
    expect(JSON.stringify(routed)).not.toContain('fake-key');
    expect(attempt.mock.calls.map(([provider]) => provider)).toEqual(['groq']);
    attempt.mockClear();
    expect(await routeLlm(attempt, {})).toEqual({
      provider: 'fallback', fallbackReason: 'Gemini key missing · Groq key missing',
    });
    expect(attempt).not.toHaveBeenCalled();
  });

  it('sends the default model IDs and honors both environment overrides', async () => {
    const requests: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, options?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : input);
      requests.push(url.hostname === 'api.groq.com' ? JSON.parse(String(options?.body)).model : url.pathname);
      return Response.json({ error: { code: 400, message: 'mocked failure' } }, { status: 400 });
    }));
    const tryModels = () => routeLlm(
      (provider, key) => generateGenieStep(provider, key, 'Mocked system', [{ role: 'user', content: 'Hello' }], {}, AbortSignal.timeout(5000)),
      { GEMINI_API_KEY: 'fake-gemini-key', GROQ_API_KEY: 'fake-groq-key' },
    );
    vi.stubEnv('GEMINI_MODEL', undefined);
    vi.stubEnv('GROQ_MODEL', undefined);
    await tryModels();
    vi.stubEnv('GEMINI_MODEL', ' custom-gemini-model ');
    vi.stubEnv('GROQ_MODEL', 'custom-groq-model');
    await tryModels();
    expect(requests).toEqual([
      expect.stringContaining('/models/gemini-3.5-flash-lite:'), 'openai/gpt-oss-20b',
      expect.stringContaining('/models/custom-gemini-model:'), 'custom-groq-model',
    ]);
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
      expect(result).toMatchObject({
        provider: 'groq', text: expect.stringContaining('₹343'),
        fallbackReason: 'Gemini rate-limited (429) · Groq error (503)',
      });
      expect(groqRequests).toHaveLength(2);
      expect(groqRequests[1]).toContain('tool-call-1');
      expect(call.mock.calls.map(([name]) => name)).toEqual(['view_cart', 'add_to_cart']);
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });
});

describe('hosted Genie replies and tool input', () => {
  const current = { items: [], total: 0, etaMinutes: null, warnings: [] };
  const preview = {
    confirmation_id: 'fa61bc1f-0eab-4e25-ab32-2d06c8274f88', expires_at: '2026-12-22T12:00:00.000Z',
    restaurant: { id: 'R001', name: 'Chaat Hub', cuisine: 'South Indian' },
    items: [{ dishId: 'D0003', name: 'Rava Upma', quantity: 1, unitPrice: 343, subtotal: 343, prepMinutes: 10 }],
    total: 343, eta_minutes: 10, address: 'Bengaluru City Centre', requires_high_value_ack: false,
    safety_receipt: {
      diet_checked: 'veg', allergens_checked: ['peanut'], budget_cap: 500, total: 343,
      restaurant_open: true, warnings: ['Outside usual hours'], disclaimer: 'Confirm severe allergies with the restaurant.',
    },
  };

  function mockReplies(...replies: Array<string | { tool: string; input: unknown; text?: string }>) {
    vi.stubEnv('GEMINI_API_KEY', '');
    vi.stubEnv('GROQ_API_KEY', 'fake-groq-key');
    const fetch = vi.fn(async () => {
      const reply = replies.shift();
      if (reply === undefined) return Response.json({ error: { message: 'unexpected call' } }, { status: 500 });
      const message = typeof reply === 'string' ? { role: 'assistant', content: reply } : {
        role: 'assistant', content: reply.text ?? null,
        tool_calls: [{ id: 'tool-1', type: 'function', function: {
          name: reply.tool, arguments: JSON.stringify(reply.input),
        } }],
      };
      return Response.json({
        id: 'mock-turn', model: 'openai/gpt-oss-20b', created: 1, object: 'chat.completion',
        choices: [{ index: 0, message, finish_reason: typeof reply === 'string' ? 'stop' : 'tool_calls' }],
        usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
      });
    });
    vi.stubGlobal('fetch', fetch);
    return fetch;
  }

  function hostedTurn(message: string, constraints: Parameters<typeof runGenieTurn>[0]['constraints'] = {
    excludedAllergens: [], maxEtaMinutes: null,
  }) {
    const call = vi.fn(async (tool: string) => ({ ok: true as const, output: tool === 'preview_order' ? preview : current }));
    const onPreview = vi.fn(async () => {});
    const emitTrace = vi.fn();
    const turn = runGenieTurn({
      message, history: [], allowHosted: true, constraints,
      bridge: {
        listTools: async () => genieToolNames.map((name) => ({ name, description: name, inputSchema: { type: 'object' } })),
        call, close: async () => {},
      },
      emitTrace, emitCart: () => {}, onPreview,
    });
    return { turn, call, onPreview, emitTrace };
  }

  it('preserves a clarifying question when the model needs no tools', async () => {
    mockReplies('Which cuisine would you like?');
    const { turn, call } = hostedTurn('I have no idea what to eat');
    expect(await turn).toMatchObject({ provider: 'groq', text: 'Which cuisine would you like?' });
    expect(call.mock.calls).toEqual([['view_cart', undefined]]);
  });

  it('preserves hosted text after a non-preview tool returns', async () => {
    mockReplies({ tool: 'view_cart', input: {} }, 'Your cart is empty. Would you like a menu?');
    expect(await hostedTurn('What is in my cart?').turn)
      .toMatchObject({ provider: 'groq', text: 'Your cart is empty. Would you like a menu?' });
  });

  it('serializes only the allowed constraints even when passed a full session object', async () => {
    mockReplies('What sounds good?');
    const fetch = vi.mocked(globalThis.fetch);
    const session = {
      excludedAllergens: ['peanut'], maxEtaMinutes: 30, userId: 'session-user-id',
      messages: [{ role: 'assistant', content: 'Prior catalogue-only dish label' }],
    };
    await hostedTurn('Help me choose', session).turn;
    const prompt = JSON.parse(String(fetch.mock.calls[0][1]?.body)).messages[0].content;
    expect(prompt).toContain('"constraints":{"excludedAllergens":["peanut"],"maxEtaMinutes":30}');
    expect(prompt).not.toContain('Prior catalogue-only dish label');
    expect(prompt).not.toContain('session-user-id');
  });

  it.each([
    { message: 'Preview my order', address: '18 Sapphire Road', forwarded: {} },
    { message: 'Preview my order. Delivery address: 18 Sapphire Road', address: '18 Sapphire Road', forwarded: { address: '18 Sapphire Road' } },
    { message: 'Preview my order. Delivery address: 18 Sapphire Road', address: '999 Violet Lane', forwarded: {} },
  ])('uses the receipt and forwards only an explicit matching address for $message ($address)', async ({ message, address, forwarded }) => {
    const fetch = mockReplies({ tool: 'preview_order', input: { address }, text: 'The total is ₹1.' });
    const { turn, call, onPreview } = hostedTurn(message);
    const reply = await turn;
    expect(call).toHaveBeenLastCalledWith('preview_order', forwarded);
    expect(onPreview).toHaveBeenCalledWith(preview);
    expect(reply.text).toContain('Total ₹343');
    expect(reply.text).toContain('Outside usual hours');
    expect(reply.text).not.toContain('The total is ₹1.');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('handles a non-object tool input without sending it to MCP', async () => {
    mockReplies({ tool: 'preview_order', input: ['not an object'] });
    const { turn, call, onPreview, emitTrace } = hostedTurn('Show what you can do');
    await expect(turn).resolves.toMatchObject({ text: expect.any(String) });
    expect(call.mock.calls).toEqual([['view_cart', undefined]]);
    expect(onPreview).not.toHaveBeenCalled();
    expect(emitTrace).toHaveBeenCalledWith(expect.objectContaining({ status: 'error', reasonCode: 'INVALID_TOOL_INPUT' }));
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
