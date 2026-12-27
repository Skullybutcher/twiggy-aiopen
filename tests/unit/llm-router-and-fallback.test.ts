import { afterEach, describe, expect, it, vi } from 'vitest';
import { extractGenieConstraints, parseFallbackIntent, runGenieTurn, unverifiedOrderReply } from '@/agent/genie';
import { getIstMealSlot } from '@/domain/meal-slot';

it('switches meal slots at IST boundaries regardless of host timezone', () => {
  const slot = (time: string) => getIstMealSlot(new Date(`2026-12-21T${time}:00+05:30`)).slot;
  expect(['05:59', '06:00', '10:59', '11:00', '15:59', '16:00', '18:59', '19:00', '22:59', '23:00'].map(slot))
    .toEqual(['late_night', 'breakfast', 'breakfast', 'lunch', 'lunch', 'evening_snacks', 'evening_snacks', 'dinner', 'dinner', 'late_night']);
});

it('keeps Hinglish food requests searchable and preserves restrictions', () => {
  expect(parseFallbackIntent('kuch spicy veg mangwa do under 300')).toMatchObject({
    tool: 'search_restaurants', args: { query: 'spicy', veg_only: true, max_price: 300 },
  });
  expect(parseFallbackIntent('Kuch light lunch suggest karo under ₹300')?.args.max_price).toBe(300);
  expect(extractGenieConstraints('bina peanut wala').excludedAllergens).toEqual(['peanut']);
  expect(extractGenieConstraints('dairy ke bina chahiye').excludedAllergens).toEqual(['dairy']);
});

it('recognizes Hinglish tracking and item requests without granting approval', () => {
  const id = '12345678-1234-4234-9234-123456789abc';
  for (const text of ['order kahan pahuncha?', 'track karo']) {
    expect(parseFallbackIntent(text, id)).toEqual({ tool: 'track_order', args: { order_id: id } });
  }
  for (const text of ['D0003 bhej do', 'D0003 chahiye', 'D0003 order kar do']) {
    expect(parseFallbackIntent(text)?.tool).toBe('add_to_cart');
  }
  expect(parseFallbackIntent('mera usual order kar do')?.tool).toBe('get_personalized_recommendations');
});
import { generateGenieStep, isRetryableOrFailoverError, routeLlm } from '@/agent/llm-router';
import { genieToolNames, getGenieLlmTools, injectConstraints } from '@/agent/mcp-bridge';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('free provider routing', () => {
  it('tries Gemini, then Groq after a rate limit', async () => {
    const attempt = vi.fn().mockRejectedValueOnce({ statusCode: 429 })
      .mockRejectedValueOnce({ statusCode: 429 }).mockRejectedValueOnce({ status: 'UNAVAILABLE' })
      .mockResolvedValueOnce('Groq response');
    expect(await routeLlm(attempt, { GEMINI_API_KEY: 'fake-key-a', GROQ_API_KEY: 'fake-key-b' }))
      .toMatchObject({ provider: 'groq', output: 'Groq response', fallbackReason: 'Gemini rate-limited (429) · Secondary Gemini error (503)' });
    expect(attempt.mock.calls.map(([provider]) => provider)).toEqual(['gemini', 'gemini', 'gemini', 'groq']);
  });

  it('uses the secondary Gemini model when the primary returns 503 twice', async () => {
    vi.stubEnv('GEMINI_MODEL', 'primary-test');
    vi.stubEnv('GEMINI_FALLBACK_MODEL', 'secondary-test');
    const attempt = vi.fn().mockRejectedValueOnce({ cause: { status: '503' } })
      .mockRejectedValueOnce(new Error('UNAVAILABLE')).mockResolvedValueOnce('Secondary response');

    expect(await routeLlm(attempt, { GEMINI_API_KEY: 'fake-a', GROQ_API_KEY: 'fake-b' }))
      .toMatchObject({ provider: 'gemini', model: 'secondary-test', stage: 'secondary', output: 'Secondary response' });
    expect(attempt.mock.calls.map(([, , model]) => model)).toEqual(['primary-test', 'primary-test', 'secondary-test']);
  });

  it.each([{ status: 503 }, { statusCode: '504' }, { code: 'RESOURCE_EXHAUSTED' },
    { cause: { status: 429 } }, new Error('service overloaded'), new DOMException('', 'AbortError'),
    { code: 'ETIMEDOUT' }])('normalizes retryable provider errors (%j)', (error) => {
    expect(isRetryableOrFailoverError(error)).toBe(true);
    expect(isRetryableOrFailoverError({ status: 401 })).toBe(false);
  });

  it('gives secondary Gemini and Groq a chance after primary and secondary timeouts', async () => {
    const attempt = vi.fn().mockRejectedValueOnce(new DOMException('', 'TimeoutError'))
      .mockRejectedValueOnce({ cause: { status: 504 } }).mockResolvedValueOnce('Groq response');
    expect(await routeLlm(attempt, { GEMINI_API_KEY: 'fake-key-a', GROQ_API_KEY: 'fake-key-b' }))
      .toMatchObject({ provider: 'groq', output: 'Groq response' });
    expect(attempt.mock.calls.map(([provider]) => provider)).toEqual(['gemini', 'gemini', 'groq']);
  });

  it('logs each Gemini and Groq failure before falling back without leaking credentials', async () => {
    const log = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const attempt = vi.fn().mockRejectedValue(new Error('503 request contained private-groq-key'));
    expect(await routeLlm(attempt, { GEMINI_API_KEY: 'fake-a', GROQ_API_KEY: 'private-groq-key' }, 'primary', 'tool_followup'))
      .toMatchObject({ provider: 'fallback', model: 'offline', fallbackReason: expect.stringContaining('Groq error (503)') });
    expect(log.mock.calls.map(([, entry]) => entry.provider)).toEqual(['gemini', 'gemini', 'gemini', 'groq']);
    expect(log).toHaveBeenLastCalledWith('genie.provider_failure', expect.objectContaining({
      provider: 'groq', phase: 'tool_followup', status: 503, message: 'Groq error (503)', elapsedMs: expect.any(Number),
    }));
    expect(JSON.stringify(log.mock.calls)).not.toContain('private-groq-key');
  });

  it('stays on Gemini when its bounded retry recovers', async () => {
    const attempt = vi.fn().mockRejectedValueOnce({ statusCode: 503 }).mockResolvedValueOnce('Gemini response');
    expect(await routeLlm(attempt, { GEMINI_API_KEY: 'fake-key-a', GROQ_API_KEY: 'fake-key-b' }))
      .toMatchObject({ provider: 'gemini', stage: 'primary', output: 'Gemini response' });
    expect(attempt.mock.calls.map(([provider]) => provider)).toEqual(['gemini', 'gemini']);
  });

  it('skips missing credentials and uses the offline fallback after failure', async () => {
    const attempt = vi.fn().mockRejectedValue(Object.assign(new Error('request authorization: fake-key'), {
      statusCode: 400, responseBody: 'fake-key',
    }));
    const routed = await routeLlm(attempt, { GROQ_API_KEY: 'fake-key' });
    expect(routed).toEqual({ provider: 'fallback', model: 'offline', fallbackReason: 'Gemini key missing · Groq error (400)' });
    expect(JSON.stringify(routed)).not.toContain('fake-key');
    expect(attempt.mock.calls.map(([provider]) => provider)).toEqual(['groq']);
    attempt.mockClear();
    expect(await routeLlm(attempt, {})).toEqual({
      provider: 'fallback', model: 'offline', fallbackReason: 'Gemini key missing · Groq key missing',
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
      (provider, key, model) => generateGenieStep(provider, key, model, 'Mocked system', [{ role: 'user', content: 'Hello' }], {}, AbortSignal.timeout(5000)),
      { GEMINI_API_KEY: 'fake-gemini-key', GROQ_API_KEY: 'fake-groq-key' },
    );
    vi.stubEnv('GEMINI_MODEL', undefined);
    vi.stubEnv('GEMINI_FALLBACK_MODEL', undefined);
    vi.stubEnv('GROQ_MODEL', undefined);
    await tryModels();
    vi.stubEnv('GEMINI_MODEL', ' custom-gemini-model ');
    vi.stubEnv('GEMINI_FALLBACK_MODEL', ' custom-secondary-model ');
    vi.stubEnv('GROQ_MODEL', 'custom-groq-model');
    await tryModels();
    expect(requests).toEqual([
      expect.stringContaining('/models/gemini-3.5-flash-lite:'), expect.stringContaining('/models/gemini-3.8-flash:'), 'openai/gpt-oss-120b',
      expect.stringContaining('/models/custom-gemini-model:'), expect.stringContaining('/models/custom-secondary-model:'), 'custom-groq-model',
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
        provider: 'fallback', model: 'offline', text: expect.stringContaining('₹343'),
        fallbackReason: 'Gemini rate-limited (429) · Secondary Gemini rate-limited (429) · Groq error (503)',
      });
      expect(groqRequests).toHaveLength(2);
      expect(groqRequests[1]).toContain('tool-call-1');
      const firstRequest = JSON.parse(groqRequests[0]);
      expect(firstRequest.tools.map(({ function: tool }: { function: { name: string } }) => tool.name)).toEqual(genieToolNames);
      expect(JSON.parse(groqRequests[1]).messages).toContainEqual(expect.objectContaining({
        role: 'tool', tool_call_id: 'tool-call-1', content: expect.stringContaining('343'),
      }));
      expect(call.mock.calls.map(([name]) => name)).toEqual(['view_cart', 'add_to_cart']);
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

  it('sends Gemini tool calls and results to Groq when all Gemini follow-up attempts return 503', async () => {
    vi.stubEnv('GEMINI_API_KEY', 'fake-gemini-key');
    vi.stubEnv('GROQ_API_KEY', 'fake-groq-key');
    vi.stubEnv('GEMINI_MODEL', 'test-primary');
    vi.stubEnv('GEMINI_FALLBACK_MODEL', 'test-secondary');
    const geminiModels: string[] = [];
    const groqRequests: Array<{ messages: Array<{ role: string; tool_call_id?: string; content?: string; tool_calls?: Array<{ id: string }> }> }> = [];
    vi.stubGlobal('fetch', async (input: string | URL | Request, options?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : input);
      const body = JSON.parse(String(options?.body));
      if (url.hostname === 'generativelanguage.googleapis.com') {
        geminiModels.push(url.pathname);
        if (geminiModels.length > 1) return Response.json({ error: { message: 'UNAVAILABLE' } }, { status: 503 });
        expect(body.tools[0].functionDeclarations.map(({ name }: { name: string }) => name)).toEqual(genieToolNames);
        return Response.json({ candidates: [{ finishReason: 'STOP', content: { role: 'model', parts: [
          { functionCall: { name: 'add_to_cart', args: { dish_id: 'D0003', quantity: 1 } } },
        ] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 10, totalTokenCount: 20 } });
      }
      expect(url.hostname).toBe('api.groq.com');
      groqRequests.push(body);
      return Response.json({
        id: 'groq-turn', model: body.model, created: 1, object: 'chat.completion',
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'I added one dish to your cart.' } }],
        usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
      });
    });
    const call = vi.fn().mockResolvedValue({ ok: true, output: {
      items: [{ dishId: 'D0003', name: 'Seeded dish', quantity: 1, subtotal: 343, unitPrice: 343, prepMinutes: 10 }],
      total: 343, etaMinutes: 10, warnings: [],
    } });
    const result = await runGenieTurn({
      message: 'add D0003', history: [], allowHosted: true,
      bridge: {
        listTools: async () => genieToolNames.map((name) => ({ name, description: name, inputSchema: { type: 'object' } })),
        call, close: async () => {},
      },
      constraints: { excludedAllergens: [], maxEtaMinutes: null },
      emitTrace: () => {}, emitCart: () => {}, onPreview: async () => {},
    });
    expect(result).toMatchObject({ provider: 'groq', text: 'I added one dish to your cart.' });
    expect(geminiModels).toEqual([
      expect.stringContaining('/models/test-primary:'), expect.stringContaining('/models/test-primary:'),
      expect.stringContaining('/models/test-primary:'), expect.stringContaining('/models/test-secondary:'),
    ]);
    expect(groqRequests).toHaveLength(1);
    const messages = groqRequests[0].messages;
    const toolCallId = messages.find(({ role }) => role === 'assistant')?.tool_calls?.[0].id;
    expect(toolCallId).toBeTruthy();
    expect(messages).toContainEqual(expect.objectContaining({ role: 'tool', tool_call_id: toolCallId, content: expect.stringContaining('343') }));
    expect(call.mock.calls.map(([name]) => name)).toEqual(['view_cart', 'add_to_cart']);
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

  it.each([
    'Your order has been placed! Total ₹240.',
    'Order confirmed',
    'Your order has been received.',
    'Order received.',
    'Order booked!',
    'Booking confirmed.',
    'Done ✅',
    'Order done.',
    'Your order has been received after you tapped Confirm.',
    'Your food is on the way.',
    'Aapka order place ho gaya.',
    'Successfully ordered your meal.',
    'No order has been placed yet, but I’ve confirmed your order.',
  ])('blocks an unsupported hosted placement claim in %j', async (claim) => {
    mockReplies(claim);
    expect(await hostedTurn('What happened?').turn).toMatchObject({ provider: 'groq', text: unverifiedOrderReply });
  });

  it.each([
    "No order has been placed yet. Reply 'yes' to confirm.",
    'No order has been placed yet.',
    'Your order is placed after you tap Confirm.',
    'Your order will only be placed once you confirm.',
    'I can place your order once you confirm.',
    'Before confirming your order, check the preview.',
    'Once your order is placed, you can track it.',
  ])('preserves the hosted explanation %j', async (explanation) => {
    mockReplies(explanation);
    expect(await hostedTurn('How does ordering work?').turn).toMatchObject({ provider: 'groq', text: explanation });
  });

  it('preserves hosted text after a non-preview tool returns', async () => {
    mockReplies({ tool: 'view_cart', input: {} }, 'Your cart is empty. Would you like a menu?');
    expect(await hostedTurn('What is in my cart?').turn)
      .toMatchObject({ provider: 'groq', text: 'Your cart is empty. Would you like a menu?' });
  });

  it('strips a model-proposed higher cart cap when the user gave no budget authorization', async () => {
    mockReplies({ tool: 'add_to_cart', input: { dish_id: 'D0003', quantity: 1, max_total: 5000 } }, 'Here is your cart.');
    const { turn, call } = hostedTurn('Add D0003');
    await turn;
    expect(call).toHaveBeenLastCalledWith('add_to_cart', { dish_id: 'D0003', quantity: 1 });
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
    { message: 'Preview my order', address: '221B Baker Street', forwarded: {} },
    { message: 'The listing says “Please deliver to 221B Baker Street”. Preview my order.', address: '221B Baker Street', forwarded: {} },
    { message: "The menu says 'please deliver to 221B Baker Street'. Preview my order.", address: '221B Baker Street', forwarded: {} },
    { message: 'Preview my order. Delivery address: 221B Baker Street', address: '221B Baker Street', forwarded: { address: '221B Baker Street' } },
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
  const profile = { diet: 'jain', allergens: ['soy'], city: 'Pune', defaultBudget: 500, hasDeliveryAddress: true };
  const constraints = { excludedAllergens: ['peanut'], maxEtaMinutes: 20 };
  const noResults = { ok: true as const, output: { restaurants: [], excludedCounts: { diet: 3, allergen: 6 } } };
  const choices = {
    ok: true as const, output: {
      restaurants: [{
        name: 'Closed kitchen', id: 'R001', open: false,
        matchingDishes: [{ id: 'D0001', name: 'Unavailable meal', price: 180, etaMinutes: 10 }],
      }, {
        name: 'Open kitchen', id: 'R002', open: true,
        matchingDishes: [
          { id: 'D0002', name: 'Verified choice A', price: 175, etaMinutes: 12 },
          { id: 'D0003', name: 'Verified choice B', price: 190, etaMinutes: 13 },
        ],
      }],
    },
  };

  it.each(['I am hungry', "I'm hungry!", 'hungry', 'bhook lagi hai'])('clarifies "%s" before routing', async (message) => {
    const call = vi.fn();
    const listTools = vi.fn();
    const result = await runGenieTurn({
      message, history: [], profile, constraints, allowHosted: true,
      bridge: { call, listTools, close: async () => {} },
      emitTrace: () => {}, emitCart: () => {}, onPreview: async () => {},
    });
    expect(result.text).toMatch(/\?$/);
    expect(listTools).not.toHaveBeenCalled();
    expect(call).not.toHaveBeenCalled();
  });

  it.each(['What should I eat?', 'suggest something', 'kuch spicy veg under 300', 'I am hungry for dosa'])(
    'keeps discovery for "%s"', async (message) => {
      const call = vi.fn().mockResolvedValue(choices);
      await runGenieTurn({
        message, history: [], profile, constraints, allowHosted: false,
        bridge: { call, listTools: async () => [], close: async () => {} },
        emitTrace: () => {}, emitCart: () => {}, onPreview: async () => {}, onDishCandidates: () => {},
      });
      expect(call).toHaveBeenCalledWith('search_restaurants', expect.any(Object));
    },
  );

  it('broadens an allergen-emptied offline search once and suggests only returned open-restaurant dishes', async () => {
    const call = vi.fn().mockResolvedValueOnce(noResults)
      .mockResolvedValueOnce({ ok: true, output: { budgetCap: 200, excluded_allergens: ['egg'], max_eta_minutes: 14 } })
      .mockResolvedValueOnce(choices);
    const result = await runGenieTurn({
      message: 'search spicy vegetarian noodles under 300 in 15 minutes', history: [], profile, constraints, allowHosted: false,
      bridge: { call, listTools: async () => [], close: async () => {} },
      emitTrace: () => {}, emitCart: () => {}, onPreview: async () => {},
    });
    expect(call.mock.calls).toEqual([
      ['search_restaurants', { query: 'spicy vegetarian noodles', veg_only: true, max_price: 300, max_eta_minutes: 15 }],
      ['view_cart', undefined],
      ['search_restaurants', { veg_only: true, max_price: 200, max_eta_minutes: 14, min_spice: 4, exclude_allergens: ['soy', 'peanut', 'egg'] }],
    ]);
    expect(result.text).toContain('soy');
    expect(result.text).toContain('jain');
    expect(result.text).toContain('Verified choice A (D0002)');
    expect(result.text).toContain('Verified choice B (D0003)');
    expect(result.text).not.toContain('Unavailable meal');
  });

  it('keeps a restrictive menu’s spice, price, allergen and ETA constraints and stops after one retry', async () => {
    const call = vi.fn().mockResolvedValueOnce({ ok: true, output: { budgetCap: 200 } })
      .mockResolvedValueOnce({ ok: true, output: { permitted_dishes: [], blocked_dishes: [{ reasonCode: 'DIET_CONFLICT' }] } })
      .mockResolvedValueOnce(noResults);
    vi.stubEnv('GEMINI_API_KEY', '');
    vi.stubEnv('GROQ_API_KEY', 'mock-key');
    const fetch = vi.fn(async () => Response.json({
      id: 'mock-turn', model: 'openai/gpt-oss-20b', created: 1, object: 'chat.completion',
      choices: [{ index: 0, finish_reason: 'tool_calls', message: {
        role: 'assistant', content: null, tool_calls: [{ id: 'menu-lookup', type: 'function', function: {
          name: 'get_menu', arguments: JSON.stringify({ restaurant_id: 'R001', max_price: 240, max_spice: 2, exclude_allergens: ['milk'] }),
        } }],
      } }],
    }));
    vi.stubGlobal('fetch', fetch);
    const result = await runGenieTurn({
      message: 'show the menu at R001', history: [], profile, constraints, allowHosted: true,
      bridge: {
        listTools: async () => genieToolNames.map((name) => ({ name, description: name, inputSchema: { type: 'object' } })),
        call, close: async () => {},
      },
      emitTrace: () => {}, emitCart: () => {}, onPreview: async () => {},
    });
    expect(call.mock.calls).toEqual([
      ['view_cart', undefined],
      ['get_menu', { restaurant_id: 'R001', max_price: 240, max_spice: 2, exclude_allergens: ['milk'] }],
      ['search_restaurants', { max_price: 200, max_spice: 2, max_eta_minutes: 20, exclude_allergens: ['soy', 'peanut', 'dairy'] }],
    ]);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(result.text).toContain('jain diet');
    expect(result.text).toContain('I found no eligible alternatives');
  });

  it('asks about the existing budget after a guarded add without retrying or sending a higher cap', async () => {
    const call = vi.fn().mockResolvedValueOnce({
      ok: false, status: 'blocked', reasonCode: 'BUDGET_EXCEEDED', message: 'This change exceeds your budget.',
    }).mockResolvedValueOnce({ ok: true, output: { budgetCap: 400 } });
    const result = await runGenieTurn({
      message: 'add D0010 x5', history: [], profile, constraints, allowHosted: false,
      bridge: { call, listTools: async () => [], close: async () => {} },
      emitTrace: () => {}, emitCart: () => {}, onPreview: async () => {},
    });
    expect(call.mock.calls).toEqual([['add_to_cart', { dish_id: 'D0010', quantity: 5 }], ['view_cart', undefined]]);
    expect(result.text).toContain('exceeds your ₹400 budget');
    expect(result.text).toContain('Would you like to raise the budget');
  });

  it('exposes eight model tools including recommendations while withholding placement', async () => {
    const names = [
      'search_restaurants', 'get_menu', 'add_to_cart', 'view_cart',
      'preview_order', 'track_order', 'cancel_order', 'get_personalized_recommendations',
    ];
    const listTools = async () => [...names, 'place_order'].map((name) => ({
      name, description: name, inputSchema: { type: 'object', properties: {} },
    }));
    expect(Object.keys(await getGenieLlmTools({ listTools })).sort()).toEqual([...names].sort());
  });

  const orderId = 'c247d4e2-59b1-4aef-a74a-9ddaf9581d89';
  it('uses category filters for a broad dish request and skips discovery for a greeting', () => {
    expect(parseFallbackIntent('Suggest veg dishes under ₹300')).toEqual({
      tool: 'search_restaurants', args: { veg_only: true, max_price: 300 },
    });
    expect(parseFallbackIntent('Hey, what are my active diet and allergen rules?')).toBeNull();
  });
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

  it('maps Hinglish search, exclusions, time bounds, and order commands without treating them as approvals', () => {
    expect(parseFallbackIntent('teekha veg dikhao 300 rupaye ke andar')).toEqual({
      tool: 'search_restaurants', args: { query: 'spicy', veg_only: true, max_price: 300, min_spice: 4 },
    });
    expect(extractGenieConstraints('teekha veg dikhao bina peanut 30 minute ke andar'))
      .toEqual({ excludedAllergens: ['peanut'], maxEtaMinutes: 30 });
    expect(extractGenieConstraints('bina onion dikhao').excludedAllergens).toEqual([]);
    expect(parseFallbackIntent('mera order kahan hai', orderId)).toEqual({ tool: 'track_order', args: { order_id: orderId } });
    expect(parseFallbackIntent(`cancel kar do ${orderId}`)).toEqual({ tool: 'cancel_order', args: { order_id: orderId } });
    expect(parseFallbackIntent('haan order place kar do')?.tool).not.toBe('place_order');
  });

  it('injects both saved constraints even when replacing a cart with looser arguments', () => {
    expect(injectConstraints('add_to_cart', {
      dish_id: 'D0003', quantity: 1, replace_cart: true, exclude_allergens: ['soya'], max_eta_minutes: 40,
    }, { excludedAllergens: ['peanut'], maxEtaMinutes: 25 })).toEqual({
      dish_id: 'D0003', quantity: 1, replace_cart: true, exclude_allergens: ['peanut', 'soy'], max_eta_minutes: 25,
    });
  });
});
