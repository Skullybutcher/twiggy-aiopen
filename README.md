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

Use **Node.js 24** (also pinned in .nvmrc and package.json), npm, and a dedicated Neon PostgreSQL development database. The settings below match .env.example. The database URL is required. Model IDs have defaults, and EVAL_DATABASE_URL is optional. SIM_SPEED is an optional order simulator speed multiplier that defaults to 1.

Create `.env.local` at the repository root and fill in the database URL. The model keys are optional. Leave both blank to use the deterministic offline parser.

Copy the pooled Neon connection string (the hostname contains `-pooler`) for `DATABASE_URL`. The app uses Neon HTTP for queries and atomic SQL. The integration suite also runs against Neon and prewarms it once before workers start.

```dotenv
DATABASE_URL=<NEON_POSTGRES_CONNECTION_STRING>
GEMINI_API_KEY=
GROQ_API_KEY=
GEMINI_MODEL=gemini-3.5-flash-lite
GEMINI_FALLBACK_MODEL=gemini-3.8-flash
GROQ_MODEL=openai/gpt-oss-120b
EVAL_DATABASE_URL=
# SIM_SPEED=1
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

## Reviewer access

In an incognito window, select **Try the demo** on either `/` or `/login` to start an isolated session. The demo defaults to Hyderabad, veg, peanut excluded, and ₹500. You can also create a disposable account at `/signup`.

Automated MCP clients can provision an isolated account using the exact public contract. The response shape is {"token":"..."}.

```sh
curl -X POST https://twiggy-aiopen.vercel.app/api/eval/token -H "Content-Type: application/json" --data '{"diet":"veg","allergens":["peanut"],"city":"Bangalore","budget":500}'
```

Use the returned token in the Authorization header of /mcp. The CLI eval runner handles synthetic-account cleanup.

## Feature status

| Requirement | Status | Entry points / implementation |
| --- | --- | --- |
| M1 Auth, profile and isolation | Implemented | /signup, /login, /profile; src/services/auth.ts |
| M2 Commerce and lifecycle | Implemented | /restaurants, /api/cart, /orders; src/services/orders.ts |
| M3 Eight typed MCP tools | Implemented | /mcp; src/mcp/tools.ts |
| M4 Genie agent and approval | Implemented | /chat, /api/chat; src/agent/genie.ts |
| M5 Shared safety guardrails | Implemented | src/domain/guardrails.ts; src/services/cart.ts |
| M6 Evaluation and five metrics | Implemented | scripts/eval.ts; reports/eval-sample-live-results.json |
| G1 Observable tool traces | Implemented | src/components/chat/ToolTraceList.tsx; /tokens audit activity |
| G2 Preference memory | Implemented | GET /api/suggestions; src/services/suggestions.ts |
| G3 Live tracking in chat | Implemented | /api/orders/[id]/events; src/components/orders/useOrderEvents.ts |
| Bonus Hinglish basics | Implemented | src/agent/genie.ts |
| Voice | Not implemented | No voice interface |
| Group orders | Not implemented | group_sessions schema exists; no group ordering API |
| Weather | Not implemented | No weather integration |

## Recorded M6 results

| Suite | Success | Violations | Avg tool calls | Avg / p95 latency ms | Actual spend | Paid-tier equivalent | Reply providers |
| --- | --- | ---: | ---: | --- | --- | --- | --- |
| Offline guardrails | 40/40 (100%) | 0 | 2.65 | 1,605 / 5,268 | $0.00 | $0.0000 | 8 fallback chat intents; other intents use services/MCP |
| Live organizer baseline | 20/25 (80%) | 0 | 3.00 | 7,513 / 14,053 | $0.00 free tier | $0.0479 measured usage | 16 Gemini / 7 Groq / 2 fallback |
| Live organizer after fixes | 23/25 (92%) | 0 | 2.76 | 6,848 / 11,363 | $0.00 free tier | $0.0318 measured usage | 23 Gemini / 2 Groq / 0 fallback |

- General zero-result query relaxation fixed IDs 10, 17 and 24 while preserving all hard constraints. Before/after telemetry and transcripts are retained in the live report.
- **Intent 5** was blocked by the dataset fixture. Pune has no Paneer Biryani in the seeded catalogue, so Genie could not build a preview above ₹2,000. It held the ₹400 cap and placed no order, with zero constraint violations.
- **Intent 6** was blocked by the dataset fixture. Spice House 7 does not exist in Bengaluru. R007 is Dosa Junction 7, and Spice House 64 and 94 are in Hyderabad. Genie refused with zero constraint violations, zero `description_raw` leaks, zero peanut dishes, and zero unapproved orders. Both fixture blocks count against task success.

The cost equivalent covers measured provider usage only; failed provider attempts can lack token counts. [Offline scorecard](reports/eval-scorecard.md) · [Offline JSON](reports/eval-results.json) · [Live scorecard and transcripts](reports/eval-sample-live-scorecard.md) · [Live JSON](reports/eval-sample-live-results.json)

## AI usage log

- **Gemini** helped plan the architecture, break down tasks, design prompts and evals, and review documentation.
- **OpenAI Codex / GPT** implemented the code, authored tests, and wired the frontend to the backend.
- **Claude** performed read-only security, guardrail, and submission checklist audits.
- **Human verification** covered design decisions, manual browser walkthroughs, live Vercel and MCP verification, and final review of code and eval transcripts.

Verification included 375 passing Vitest tests, typecheck, lint, production builds, a 40-intent offline suite, and 25 paced organizer intents with hosted providers.
