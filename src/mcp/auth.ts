import type { ServerContext } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { authenticateBearerToken } from '@/services/tokens';

const authContext = z.object({
  userId: z.uuid(),
  tokenId: z.uuid(),
  spendLimit: z.number().int().nonnegative().nullable(),
});

export type McpAuth = z.infer<typeof authContext>;

export function getMcpAuth(ctx: ServerContext): McpAuth | null {
  return authContext.safeParse(ctx.http?.authInfo?.extra).data ?? null;
}

export function withTwiggyMcpAuth(handler: (request: Request) => Promise<Response>) {
  return async (request: Request): Promise<Response> => {
    try {
      const authorization = request.headers.get('authorization');
      const auth = await authenticateBearerToken(request);
      if (!auth || !authorization) {
        return Response.json({ error: 'Unauthorized' }, {
          status: 401,
          headers: { 'Cache-Control': 'no-store', 'WWW-Authenticate': 'Bearer' },
        });
      }
      // mcp-handler forwards this request-local property to ctx.http.authInfo.
      request.auth = {
        token: authorization.slice('Bearer '.length),
        clientId: auth.tokenId,
        scopes: [],
        extra: auth,
      };
      const response = await handler(request);
      const headers = new Headers(response.headers);
      headers.set('Cache-Control', 'no-store');
      return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
    } catch {
      return Response.json({ error: 'MCP service unavailable' }, {
        status: 503,
        headers: { 'Cache-Control': 'no-store' },
      });
    }
  };
}
