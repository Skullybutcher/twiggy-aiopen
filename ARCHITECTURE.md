# Twiggy Genie architecture

Next.js App Router serves the browser UI, REST routes, and the stateless Streamable HTTP MCP endpoint. Neon PostgreSQL stores application state, accessed through Drizzle over Neon HTTP. The eight MCP tools use typed input and output schemas and call the same commerce services as REST. Genie calls the same `/mcp` handler through an in-process bridge with a short-lived bearer token. The bridge and model carry tool arguments and results. The commerce services and domain rules make the safety decisions. [MCP tools](src/mcp/tools.ts) · [MCP bridge](src/agent/mcp-bridge.ts)

```mermaid
flowchart LR
    UI[Browser] --> REST[REST routes]
    UI --> Chat[Chat and server approval]
    Chat --> Bridge[In-process MCP bridge]
    External[External MCP clients] --> MCP[Streamable HTTP /mcp]
    Bridge --> MCP
    REST --> Services[Commerce services]
    MCP --> Services
    Services --> Domain[Shared domain rules]
    Services --> DB[(Neon PostgreSQL)]
    Chat --> DB
```

## Central domain rules

The selection and checkout services evaluate their respective constraints through shared domain functions.

| Diet | Permitted catalogue dishes |
| --- | --- |
| `veg` | Vegetarian |
| `jain` | Vegetarian and marked Jain-friendly |
| `eggetarian` | Vegetarian or egg |
| `nonveg` | Any dish type, subject to the other rules |

The seven canonical allergens are `dairy`, `egg`, `gluten`, `peanut`, `shellfish`, `soy`, and `tree_nut`. Aliases expand to canonical restrictions. For example, `nuts` expands to `peanut` plus `tree_nut`, `cashew` maps to `tree_nut`, and `seafood` maps to `shellfish`. An explicit unknown restriction or missing safety data required by the user’s constraints yields `UNVERIFIED_DISH`. An egg dish implicitly contains `egg`, even if the catalogue omitted it. [Domain guardrails](src/domain/guardrails.ts)

Cart and checkout operations reject cross-city items with `CITY_MISMATCH`, enforce the active budget cap in integer rupees, and check the calculated ETA against the strictest applicable limit. Allergen exclusions accumulate and ETA limits can only tighten. Switching restaurants replaces the items and preserves those safety constraints. A same-restaurant update keeps the other items. [Cart service](src/services/cart.ts) · [ETA calculation](src/domain/eta.ts)

### H3 availability decision

`is_open === true` is the sole gate for restaurant availability at add, preview, and placement. The explicit catalogue flag keeps hidden tests and evals reproducible across execution times and server time zones. `open_hours` describes usual hours in IST. Outside the interval, including overnight schedules such as `18:00-02:00`, an open restaurant produces an advisory warning in the cart and preview. Search can surface closed restaurants with an availability label. [Hours rules](src/domain/hours.ts)

The catalogue’s `restaurants.description_raw` stays in storage. Public REST and MCP responses use selected, sanitized fields. The stored chat trace carries bounded tool metadata and approved payloads. Tool audit logs record the user, token identifier, tool, outcome, reason code, and timing. These surfaces omit raw catalogue descriptions and token values. [Catalogue service](src/services/search.ts) · [Chat route](src/app/api/chat/route.ts) · [Audit service](src/services/audit.ts)

## Confirmation and atomic placement

Preview records a ten-minute confirmation and a `snapshot_hash`. Its inputs include the user, restaurant, cart version, dish IDs, quantities, unit prices, delivery address, effective budget, profile diet, allergens, location and budget, cart `excluded_allergens`, and cart `max_eta_minutes`. The confirmation also stores the effective ETA limit for the placement check.

Placement checks ownership, expiry, staleness, token spend limit, and applicable guardrails. A single SQL statement on Neon HTTP locks the confirmation, cart, profile, restaurant, and current dish rows. It compares the checked snapshot and current facts and checks expiry again. It then claims the confirmation, creates the order, snapshots the line items, records the first event, and clears the cart atomically. A retry of a consumed confirmation returns its existing order with MCP `already_placed: true`. [Order service](src/services/orders.ts)

## Genie approval and model routing

The model sees seven tools. The server keeps `place_order` outside that set and calls it after the approval gate accepts an explicit confirmation. Database-backed `chat_sessions` store pending confirmations and tighten-only constraints across reloads and serverless cold starts. New safety constraints invalidate the pending preview.

An order above ₹2,000 requires a distinct second confirmation. The first acknowledgement sets the prompt flag through a compare-and-set update. Durable `requestId` deduplication replays a completed response and prevents a retry of the first acknowledgement from becoming the second. External MCP callers use the separate tool contract with a valid confirmation ID and, above ₹2,000, `high_value_ack: true`. [Approval rules](src/domain/approval.ts) · [Chat session service](src/services/chat-session.ts) · [Chat route](src/app/api/chat/route.ts)

The router targets zero-cost operation. It tries the configured Gemini model, default `gemini-3.5-flash-lite`, then Groq, default `openai/gpt-oss-20b`, then a deterministic offline parser. Missing credentials and provider failures can trigger fallback. The UI receives provider labels and bounded fallback reasons without raw provider errors. The offline evaluation clears both provider keys. [Model router](src/agent/llm-router.ts) · [Evaluation runner](scripts/eval.ts)

## Trade-offs and production next steps

| Decision | Consequence and next step |
| --- | --- |
| Budget Option B | An explicit `max_total` can raise the cart cap above the profile default. Cart and preview display a warning. A future tighten-only policy would change this contract. |
| Per-instance rate limits | In-memory counters are local to each serverless instance. Redis or Upstash would enforce shared limits across instances. |
| Per-order token spend limit | A token limit caps individual orders. A cumulative rolling limit would require durable spend accounting. |
| Search pagination | The cursor anchors to a restaurant ID in the current sorted result. An `is_open` change can reorder the next page, so restart the search if the page shifts. Stable pagination across updates would require a snapshot or versioned cursor. |
