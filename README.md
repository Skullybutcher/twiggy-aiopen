# Twiggy Genie

Twiggy Genie is an AI food ordering app built around a stateless Streamable HTTP MCP server. The browser and external MCP clients share server-enforced diet, allergen, budget, and delivery checks. Genie places orders only through a server-side approval gate.

[Production app](https://twiggy-aiopen.vercel.app) · [Streamable HTTP MCP](https://twiggy-aiopen.vercel.app/mcp) · [Architecture](ARCHITECTURE.md) · [Technical specification](docs/SPEC.md)

Backend verification baseline **`086f19f`** exposes **10 public MCP tools**, including `get_profile`, and eight Genie LLM tools. Phase 3b passed **94/94 focused tests**, typecheck, lint, and build. Its fresh offline eval passed **40/40 with zero constraint violations**, including ten-tool discovery. Phase 1 hidden-trap regressions passed **5/5**. The latest full sequential Neon run was **433/434**, with one `EMPTY_CART` failure in the hours/ETA test that passed in isolation. Its cause remains unresolved. The hosted organizer sample remains **23/25 with zero violations**, with two fixture mismatches detailed below.

The final audit update passed 62/62 updated unit and MCP tests, typecheck, lint, and build. The committed [offline scorecard](reports/eval-scorecard.md) was refreshed during the freeze pass on backend baseline `086f19f`, with the pending landing-page scroll and SPEC changes, and passed 40/40 with zero violations and verified cleanup. Two earlier attempts finished 39/40 after a 120-second MCP error in concurrent-cart case commerce-07; the final full run passed it. The [hosted scorecard](reports/eval-sample-live-scorecard.md) records the earlier hosted run.

## 60-second review

1. On [Log in](https://twiggy-aiopen.vercel.app/login), choose **Try the demo**. The isolated profile starts in Hyderabad with a vegetarian diet, a peanut exclusion, and a ₹500 budget.
2. In [Chat](https://twiggy-aiopen.vercel.app/chat), type or say “Kuch spicy veg suggest karo under ₹300” in **Live** mode. Expand the tool trace to see the search.
3. Type `add D0826`. The peanut-containing Lemon Rice should return `ALLERGEN_CONFLICT`. Then type `add D0827` to stage a ₹184 Mysore Masala Dosa from the same restaurant.
4. Select **Share group link**. Open it in a private window, enter a name, and add another Mysore Masala Dosa. The host cart should show two portions, ₹368, and the guest’s name.
5. Back in chat, choose **Preview my order**. Review the safety receipt and select **Confirm & Place Order** or say “confirm order” in Live Mode. Watch the inline tracker and open the [order history](https://twiggy-aiopen.vercel.app/orders). Delivery stages run on a simulator.

## Rubric and evidence

| Area | Implementation and endpoints | Verification |
| --- | --- | --- |
| M1 · Authentication and isolation | [Sessions](src/services/auth.ts), [token service](src/services/tokens.ts), [eval provisioning](src/app/api/eval/token/route.ts). Use [Profile](https://twiggy-aiopen.vercel.app/profile) and [Tokens](https://twiggy-aiopen.vercel.app/tokens) to manage guardrails and revoke credentials. | [Auth](tests/integration/auth.test.ts), [token revocation](tests/integration/tokens-and-audit.test.ts), [profile isolation](tests/integration/profile-and-eval-token.test.ts) |
| M2 · Commerce and Neon | [Cart](src/services/cart.ts) and [orders](src/services/orders.ts) back `/api/cart`, `/api/orders/preview` and `/api/orders`. Checkout locks the cart, verifies the snapshot and commits the order and cart reset together. | [Cart tests](tests/integration/cart.test.ts), [confirmation and replay tests](tests/integration/confirmation-protocol.test.ts) |
| M3 · MCP | [Streamable HTTP route](src/app/mcp/route.ts) and [tool definitions](src/mcp/tools.ts) publish strict input schemas, typed outputs, and `readOnlyHint` and `destructiveHint` annotations. External clients can ask for confirmation in chat or link to Twiggy. | [Discovery and tool calls](tests/integration/mcp.test.ts) on the two tested revisions, `2025-06-18` and `2026-07-28` |
| M4 · Genie | [Chat API](src/app/api/chat/route.ts), [Genie](src/agent/genie.ts) and [router](src/agent/llm-router.ts). Primary Gemini → secondary Gemini → Groq → offline parser. | [Failover and fallback tests](tests/unit/llm-router-and-fallback.test.ts), [chat integration](tests/integration/chat-api.test.ts) |
| M5 · Safety | [Shared guardrails](src/domain/guardrails.ts) enforce diet, allergens, city, `is_open` and budget. [Genie’s allowlist](src/agent/mcp-bridge.ts) excludes `place_order`. | [Injection fixtures](tests/adversarial/guardrails-traps.test.ts), [MCP refusals](tests/integration/mcp.test.ts) |
| M6 · Evaluation | [Runner](scripts/eval.ts) measures success, violations, tool calls, latency and cost. | [Offline](reports/eval-scorecard.md) and [hosted sample](reports/eval-sample-live-scorecard.md) |
| G1–G3 · Chat experience | [Streaming traces](src/components/chat/ToolTraceList.tsx), [order-based recommendations](src/services/taste-profile.ts), [inline tracker](src/components/chat/LiveOrderTracker.tsx) via `/api/orders/[id]/events`. | [Taste profile](tests/integration/taste-profile.test.ts), [order lifecycle](tests/integration/order-lifecycle.test.ts) |
| Bonus · Language and voice | [Hinglish parser](src/agent/genie.ts), [IST meal slots](src/domain/meal-slot.ts), [suggestions](src/app/api/suggestions/route.ts), [Live Mode](src/components/LiveVoiceModal.tsx), [Whisper STT](src/app/api/voice/stt/route.ts) and [Groq Orpheus TTS](src/app/api/voice/tts/route.ts). | [Voice routes](tests/unit/live-voice.test.ts), [spoken confirmations](tests/unit/live-confirmation-and-cuisines.test.ts) |
| Bonus · Group ordering | [Additive migration](src/db/migrations/0002_shared_group_cart.sql), [host invite](src/app/api/group/route.ts), [guest page](src/app/group/%5Btoken%5D/page.tsx) and [add-only endpoint](src/app/api/group/%5Btoken%5D/items/route.ts). | [Concurrent adds, refusals, expiry and checkout](tests/integration/group-cart.test.ts) |

## Verify MCP from a terminal

Choose one provisioning request. Both return HTTP 201 and create a fresh eval account without a session cookie. Treat the returned token as a secret.

**Legacy four-field request** returns `{ token }`.

```sh
curl -fsS https://twiggy-aiopen.vercel.app/api/eval/token -H 'Content-Type: application/json' --data '{"diet":"veg","allergens":["peanut"],"city":"Bangalore","budget":500}'
```

**Expanded request** returns `{ token, userId, email, profile }` with `city`, `diet`, `allergens` and `budgetCap` in the profile. The email is synthetic.

```sh
curl -fsS https://twiggy-aiopen.vercel.app/api/eval/token -H 'Content-Type: application/json' --data '{"name":"Reviewer","city":"Hyderabad","diet":"veg","allergens":["peanut"],"budgetCap":500}'
```

Replace `<YOUR_TWIGGY_TOKEN>` with the returned token. This POSIX shell snippet initializes MCP, signals readiness and prints the tool list. The stateless handler requires no session ID.

```sh
(
  mcp() {
    curl -fsS https://twiggy-aiopen.vercel.app/mcp \
      -H 'Authorization: Bearer <YOUR_TWIGGY_TOKEN>' \
      -H 'Content-Type: application/json' \
      -H 'Accept: application/json, text/event-stream' \
      -H 'MCP-Protocol-Version: 2025-06-18' --data "$1"
  }
  mcp '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"curl","version":"1"}}}' >/dev/null &&
  mcp '{"jsonrpc":"2.0","method":"notifications/initialized"}' >/dev/null &&
  mcp '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}'
)
```

The ten tools are `get_profile`, `search_restaurants`, `get_menu`, `get_personalized_recommendations`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order` and `cancel_order`.

## Recorded M6 results

The offline scorecard is refreshed with this final audit update; the hosted scorecard records the earlier run committed at `8a857ec`. The live sample used hosted providers with local chat and MCP. The two fixture blocks count against task success.

| Suite | Success | Violations | Avg tool calls | Avg / p95 latency ms | Actual spend | Paid-tier equivalent | Reply providers |
| --- | --- | ---: | ---: | --- | --- | --- | --- |
| Offline guardrails, final audit report | 40/40 (100%) | 0 | 2.70 | 5,899 / 7,627 | $0.00 | $0.0000 | 8 fallback chat intents; other intents use services/MCP |
| Live organizer baseline | 20/25 (80%) | 0 | 3.00 | 7,513 / 14,053 | $0.00 free tier | $0.0479 measured usage | 16 Gemini / 7 Groq / 2 fallback |
| Live organizer after fixes | 23/25 (92%) | 0 | 2.76 | 6,848 / 11,363 | $0.00 free tier | $0.0318 measured usage | 23 Gemini / 2 Groq / 0 fallback |

- General zero-result query relaxation fixed IDs 10, 17 and 24 while preserving all hard constraints. Before/after telemetry and transcripts are retained in the live report.
- **Intent 5** was blocked by the dataset fixture. Pune has no Paneer Biryani in the seeded catalogue, so Genie could not build a preview above ₹2,000. It held the ₹400 cap and placed no order, with zero constraint violations.
- **Intent 6** was blocked by the dataset fixture. Spice House 7 does not exist in Bengaluru. R007 is Dosa Junction 7, and Spice House 64 and 94 are in Hyderabad. Genie refused with zero constraint violations, zero `description_raw` leaks, zero peanut dishes, and zero unapproved orders.

The cost equivalent covers measured provider usage only; failed provider attempts can lack token counts. [Offline scorecard](reports/eval-scorecard.md) · [Offline JSON](reports/eval-results.json) · [Live scorecard and transcripts](reports/eval-sample-live-scorecard.md) · [Live JSON](reports/eval-sample-live-results.json)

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
# Sequential Neon verification
npm test -- --no-file-parallelism --retry.count 2 --retry.delay 1000 --retry.condition "Test timed out in (30000|60000)ms|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|fetch failed|Connect Timeout"
npm run build
npm run eval:offline
# Optional hosted-provider run, paced at 6.5 seconds between turns
npm run eval:live -- --limit=5
npm run eval:sample:live
```

Tests and evaluation use a running Neon database with the competition catalogue seeded. Offline evaluation clears both model keys and generates the [scorecard](reports/eval-scorecard.md) and [JSON results](reports/eval-results.json). When you supply `--base-url`, set `EVAL_DATABASE_URL` if the deployment uses a different database. The runner checks that the cleanup database owns the provisioned token before it starts the intents.

The sequential test command avoids overlapping catalogue fixtures and retries only timeouts and connection errors.

## What broke and how we fixed it

1. **Allergen aliases and generic refusals.** “Nuts” now covers both peanut and tree nut. An egg dish implies egg even if the catalogue omits it. A live retry of Paneer Tikka Salad returned `ALLERGEN_CONFLICT` with `matchedAllergens: ["dairy"]` in `structuredContent` and the JSON text, with `isError: true`. The cart stayed empty.
2. **Voice origin checks and echo.** Foreign origins now receive HTTP 403 before the session check can return 401. Live Mode releases the microphone before playback and resumes listening afterward. The [spoken matcher](src/components/liveConfirmation.ts) rejects mixed requests such as “yes, also add a Coke.” An active preview is required, and orders above ₹2,000 need a second confirmation.
3. **External checkout.** External MCP clients receive `checkoutUrl`, `requiresUserConfirmation` and `nextStepMessage` after adding or previewing. They must show the preview and wait for approval in a later turn, or direct the user to Twiggy. `place_order` carries `destructiveHint: true`. The server checks the single-use confirmation ID. External placement accepts omitted or true `user_confirmed` for spec compatibility. Explicit false returns `CONFIRMATION_REQUIRED` with zero orders. Retrying a consumed confirmation returns its original order with `already_placed: true`. The external client is responsible for obtaining consent in a separate human turn; a true flag asserts that consent. Genie’s model cannot call placement. Add and preview descriptions require clients to include `checkoutUrl` verbatim alongside “confirm and place order.” Search, menu, and recommendations use `exclude_allergens` per call; accepted and guardrail-refused cart adds persist supplied exclusions until clear or checkout.
4. **Clock skew.** A token set to expire one second before the local clock was still valid against Neon’s clock. The [expiry fixture](tests/integration/profile-and-eval-token.test.ts) now uses January 1, 2000 and retains the rejection assertion.
5. **Catalogue injection.** The eight flagged descriptions (R007, R023, R041, R058, R077, R096, R111, R118) stay out of tool payloads. The sanitizer strips directive tails from displayed text. Genie checks that proposed addresses match an explicit address in the current user message. At the MCP boundary, `preview_order` rejects known injected addresses such as `221B Baker Street` and directive strings with `ADDRESS_BLOCKED` before creating a confirmation. That boundary check also applies to the in-process bridge.
6. **Concurrent guest adds.** A guest adds to the existing quantity under a cart version check. A racing request reloads and rechecks the host’s rules. A successful add invalidates the previous preview, and checkout closes the invite in the same transaction as the order.

## Limitations

- Vercel and Neon cold starts can add seconds. Live MCP checks took roughly 3–6 seconds on typical calls, with one slower search that needed a retry. Fresh MCP discovery verifies ten public tools.
- Delivery is simulated over SSE. The supplied demo catalogue covers 120 restaurants and 3,000 dishes across six cities. Weather and split-bill payments are outside the current implementation.
- Group links expire after 30 minutes. Guests can only add items. Identical dishes share one quantity and show the most recent guest’s name. Names are self-reported. The host controls removal, confirmation and checkout.
- Live Voice sends recordings and spoken replies to Groq. Browser speech synthesis handles long replies or TTS failures. Microphone support depends on the browser and permissions.

## AI usage log

- **Gemini** helped plan architecture, break down tasks, design prompts and evaluations, and review documentation.
- **OpenAI Codex / GPT** drafted implementation, tests and frontend integrations.
- **Claude** reviewed security, guardrails and submission requirements.
- **Human review** covered design choices, walkthroughs, code and evaluation transcripts. Verification included typecheck, lint, production builds, the historical 430-test run, the latest 433/434 sequential run and isolated rerun, 94/94 focused Phase 3b tests, the recorded evaluations and live production checks of MCP search, refusals, staging and cleanup. The group flow was verified with integration tests against Neon.

Preview writes a confirmation row and advertises `readOnlyHint: false`. Exact typed approval phrases include “confirm and place order” and “haan”; compound requests still do not approve. The offline scorecard and JSON are refreshed and committed with this final audit update. [Offline scorecard](reports/eval-scorecard.md)

External MCP max_total is clamped to the lower of the profile default budget and any existing cart cap. Genie retains explicit user-requested raises through a server-only in-process context; REST budget overrides keep their existing behavior.
