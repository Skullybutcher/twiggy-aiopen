# Twiggy Genie

Twiggy Genie is an AI food ordering app built around a stateless Streamable HTTP MCP server. The browser and external MCP clients share server-enforced diet, allergen, budget, and delivery checks. Genie places orders only through a server-side approval gate.

[Open the live deployment](https://twiggy-aiopen.vercel.app)

| Route | Use |
| --- | --- |
| [/restaurants](https://twiggy-aiopen.vercel.app/restaurants) | Browse and filter the catalogue |
| [/chat](https://twiggy-aiopen.vercel.app/chat) | Search, build a cart, preview, and approve |
| [/orders](https://twiggy-aiopen.vercel.app/orders) | Track or cancel eligible orders |
| [/profile](https://twiggy-aiopen.vercel.app/profile) | Set diet, allergies, budget, and delivery location |
| [/tokens](https://twiggy-aiopen.vercel.app/tokens) | Issue and revoke MCP tokens and inspect recent activity |
| [/mcp](https://twiggy-aiopen.vercel.app/mcp) | Authenticated Streamable HTTP MCP endpoint |

## Five-minute review

1. Sign up on the live app and set your city to Bengaluru. In chat, enter `search vegetarian under 250`, then use `add <dish_id>` with an ID from the results. Enter `preview`, review the safety receipt, and approve before opening **Orders**.
2. Create a token under **Tokens**. Connect an MCP client using the examples below. Run `tools/list` to see the eight tool schemas, then call `search_restaurants` with `{"veg_only":true,"limit":2}`.
3. See the recorded **40/40** offline contract results and the full route and tool reference. [Offline scorecard](reports/eval-scorecard.md) · [Technical specification](docs/SPEC.md)

## Local quickstart

Use **Node.js 24 LTS** with npm and a Neon PostgreSQL database. Next.js itself accepts Node 20.9+, while the installed AI SDK, test runner, and native TypeScript seed command require a newer release. Use a dedicated development database.

Create `.env.local` at the repository root and fill in the database URL. The model keys are optional. Leave both blank to use the deterministic offline parser.

```dotenv
DATABASE_URL=<NEON_POSTGRES_CONNECTION_STRING>
GEMINI_API_KEY=
GROQ_API_KEY=
# GEMINI_MODEL=gemini-3.5-flash-lite
# GROQ_MODEL=openai/gpt-oss-20b
# EVAL_DATABASE_URL=<TARGET_DEPLOYMENT_NEON_CONNECTION_STRING>
# AUTH_SECRET is unused by the current database-backed session implementation.
```

The raw competition catalogue is supplied separately and is ignored by Git. Put both `restaurants.json` and `dishes.json` in `data/twiggy_genie_v1/`, or put both directly in `data/`. Each file is a JSON array of objects using the competition field names. Restaurants use `id` (for example, `R001`), `name`, `city`, `cuisine`, `description`, `lat`, `lng`, `rating`, `open_hours`, `is_open`, and `price_band`. Dishes use `id` (for example, `D0001`), `restaurant_id`, `name`, `price` (positive integer rupees), `veg_type`, `jain_friendly`, `spice_level`, `allergens` (array of strings), `prep_minutes`, and `rating`.

```sh
npm install
npm run db:push
npm run db:seed
npm run dev
```

Open [the local app](http://localhost:3000). The same MCP endpoint is available locally at [`/mcp`](http://localhost:3000/mcp).

## Connect an MCP client

Create a revocable bearer token under **Tokens**. Automated reviewers can send the following JSON to `POST /api/eval/token` with `Content-Type: application/json`. The endpoint returns HTTP 201 with a `token` for an isolated account.

```json
{"diet":"veg","allergens":["peanut"],"city":"Bangalore","budget":500}
```

Use `Authorization: Bearer <MCP_TOKEN>` on every MCP request. Keep your populated client configuration private.

**Cursor.** Add the following server to your MCP configuration, for example in your user-level `~/.cursor/mcp.json`.

```json
{
  "mcpServers": {
    "twiggy": {
      "url": "https://twiggy-aiopen.vercel.app/mcp",
      "headers": { "Authorization": "Bearer <MCP_TOKEN>" }
    }
  }
}
```

**Claude Desktop.** Open its developer configuration and add an entry using the `mcp-remote` bridge. Restart the client after saving. [mcp-remote configuration](https://www.npmjs.com/package/mcp-remote)

```json
{
  "mcpServers": {
    "twiggy": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://twiggy-aiopen.vercel.app/mcp", "--transport", "http-only", "--header", "Authorization:${TWIGGY_AUTH_HEADER}", "--no-oauth"],
      "env": { "TWIGGY_AUTH_HEADER": "Bearer <MCP_TOKEN>" }
    }
  }
}
```

**MCP Inspector.** Launch with `npx @modelcontextprotocol/inspector`, select **Streamable HTTP**, enter the live `/mcp` URL, and add the `Authorization` header above. Connect and list the tools. [MCP Inspector](https://github.com/modelcontextprotocol/inspector)

## Verification

```sh
npm run typecheck
npm run lint
npm test
npm run build
npm run eval:offline
# Optional hosted-provider run, paced at 6.5 seconds between turns
npm run eval:live -- --limit=5
```

Tests and evaluation use a running Neon database with the competition catalogue seeded. Offline evaluation clears both model keys and generates the [scorecard](reports/eval-scorecard.md) and [JSON results](reports/eval-results.json). When you supply `--base-url`, set `EVAL_DATABASE_URL` if the deployment uses a different database. The runner checks that the cleanup database owns the provisioned token before it starts the intents.

For implementation details, see [Architecture](ARCHITECTURE.md) and the [Technical specification](docs/SPEC.md).
