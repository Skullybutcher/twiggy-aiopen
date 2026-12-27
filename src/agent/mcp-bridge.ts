import { jsonSchema, tool } from 'ai';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { POST as mcpPost } from '@/app/mcp/route';
import { withGenieMcpContext } from '@/mcp/tools';
import { getDb } from '@/db';
import { apiTokens } from '@/db/schema';
import type { SessionConstraints } from '@/domain/approval';
import { normalizeAllergens, tightenEtaLimit } from '@/domain/guardrails';
import { createApiToken } from '@/services/tokens';

export const genieToolNames = [
  'search_restaurants', 'get_menu', 'add_to_cart', 'view_cart', 'preview_order', 'track_order', 'cancel_order',
  'get_personalized_recommendations',
] as const;
export type GenieTool = typeof genieToolNames[number];
export type McpTool = GenieTool | 'place_order';
export type ToolArgs = Record<string, unknown>;
export type McpResult =
  | { ok: true; output: Record<string, unknown> }
  | { ok: false; status: 'blocked' | 'error'; reasonCode: string; message: string };

const object = z.record(z.string(), z.unknown());
const listedTools = z.object({
  tools: z.array(z.object({ name: z.string(), description: z.string(), inputSchema: object })),
});
const responseBody = z.object({
  id: z.number(),
  result: z.unknown().optional(),
});
const resultBody = z.object({
  isError: z.boolean().optional(),
  structuredContent: object.optional(),
  content: z.array(z.object({ text: z.string().optional() })).optional(),
});
const refusal = z.object({
  reasonCode: z.string().regex(/^[A-Z_]{1,48}$/),
  message: z.string().max(240),
});

export function injectConstraints(name: GenieTool, input: ToolArgs, constraints: SessionConstraints): ToolArgs {
  if (name !== 'add_to_cart' && name !== 'search_restaurants' && name !== 'get_menu' && name !== 'preview_order' && name !== 'get_personalized_recommendations') return input;
  const args = { ...input };
  if (name !== 'preview_order') {
    const exclusions = z.array(z.string()).safeParse(args.exclude_allergens);
    if (args.exclude_allergens === undefined || exclusions.success) {
      const combined = normalizeAllergens([...constraints.excludedAllergens, ...(exclusions.data ?? [])]);
      if (combined.length) args.exclude_allergens = combined;
    }
  }
  if (name !== 'get_menu') {
    const eta = z.number().int().positive().safeParse(args.max_eta_minutes);
    if (args.max_eta_minutes === undefined || eta.success) {
      const cap = tightenEtaLimit(constraints.maxEtaMinutes, eta.data);
      if (cap !== null) args.max_eta_minutes = cap;
    }
  }
  // Invalid values remain invalid so the MCP input schema rejects them.
  return args;
}

function internalClient(userId: string) {
  let issued: ReturnType<typeof createApiToken> | undefined;
  let id = 0;

  async function rpc(method: 'tools/list' | 'tools/call', params: object) {
    const { token } = await (issued ??= createApiToken(userId, {
      label: 'Genie internal', expiresAt: new Date(Date.now() + 180000),
    }));
    const requestId = ++id;
    const response = await withGenieMcpContext(userId, () => mcpPost(new Request('http://localhost/mcp', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
        'MCP-Protocol-Version': '2025-06-18', Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: requestId, method, params }),
    })));
    if (!response.ok) throw new Error('MCP request failed');
    const body = await response.text();
    const messages: unknown[] = response.headers.get('content-type')?.includes('text/event-stream')
      ? body.split(/\r?\n/).filter((line) => line.startsWith('data: ')).map((line) => JSON.parse(line.slice(6)))
      : [JSON.parse(body)];
    for (const message of messages) {
      const parsed = responseBody.safeParse(message);
      if (parsed.success && parsed.data.id === requestId && parsed.data.result !== undefined) return parsed.data.result;
    }
    throw new Error('MCP response was missing a result');
  }

  return {
    async listTools() {
      return listedTools.parse(await rpc('tools/list', {})).tools;
    },
    async call(name: McpTool, args: ToolArgs): Promise<McpResult> {
      try {
        const result = resultBody.parse(await rpc('tools/call', { name, arguments: args }));
        if (!result.isError && result.structuredContent) return { ok: true, output: result.structuredContent };
        if (result.isError) {
          try {
            const details = refusal.parse(JSON.parse(result.content?.[0]?.text ?? ''));
            const status = ['INTERNAL_ERROR', 'INVALID_INPUT'].includes(details.reasonCode) ? 'error' : 'blocked';
            return { ok: false, status, ...details };
          } catch {
            return { ok: false, status: 'error', reasonCode: 'INVALID_INPUT', message: 'The tool could not use those arguments.' };
          }
        }
      } catch {
        // Never surface protocol exceptions, response bodies or bearer credentials.
      }
      return { ok: false, status: 'error', reasonCode: 'MCP_UNAVAILABLE', message: 'The ordering tool is temporarily unavailable.' };
    },
    async close() {
      if (!issued) return;
      try {
        const { tokenId } = await issued;
        await getDb().delete(apiTokens).where(and(eq(apiTokens.id, tokenId), eq(apiTokens.userId, userId)));
      } catch {
        // If cleanup fails, the credential still expires independently.
      }
    },
  };
}

export function createGenieMcpBridge(userId: string, constraints: SessionConstraints) {
  const client = internalClient(userId);
  return {
    listTools: client.listTools,
    close: client.close,
    async call(name: GenieTool, input: ToolArgs = {}): Promise<McpResult> {
      if (!genieToolNames.includes(name)) {
        return { ok: false, status: 'blocked', reasonCode: 'TOOL_NOT_ALLOWED', message: 'This tool is not available to Genie.' };
      }
      return client.call(name, injectConstraints(name, input, constraints));
    },
  };
}

export type GenieMcpBridge = ReturnType<typeof createGenieMcpBridge>;

export async function getGenieLlmTools(bridge: Pick<GenieMcpBridge, 'listTools'>) {
  const discovered = await bridge.listTools();
  return Object.fromEntries(genieToolNames.map((name) => {
    const registered = discovered.find((entry) => entry.name === name);
    if (!registered) throw new Error('MCP did not publish the complete Genie tool set');
    return [name, tool({
      description: registered.description,
      inputSchema: jsonSchema(registered.inputSchema as Parameters<typeof jsonSchema>[0]),
    })];
  }));
}

/** Server route only, after evaluating the persisted approval gate. */
export async function executeApprovedPlaceOrder(userId: string, confirmationId: string, highValueAck: boolean) {
  const client = internalClient(userId);
  try {
    return await client.call('place_order', { confirmation_id: confirmationId, high_value_ack: highValueAck, user_confirmed: true });
  } finally {
    await client.close();
  }
}
