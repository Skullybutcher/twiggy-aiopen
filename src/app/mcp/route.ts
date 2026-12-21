import { createMcpHandler } from 'mcp-handler';
import { withTwiggyMcpAuth } from '@/mcp/auth';
import { registerTools } from '@/mcp/tools';

export const runtime = 'nodejs';

const handler = withTwiggyMcpAuth(createMcpHandler(registerTools, {
  serverInfo: { name: 'Twiggy Genie', version: '0.1.0' },
  maxSubscriptions: 0,
  telemetry: false,
}));

export { handler as GET, handler as POST, handler as DELETE };
