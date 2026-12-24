# Twiggy Genie architecture

Next.js App Router serves the browser UI, REST routes, and the stateless Streamable HTTP MCP endpoint. Neon PostgreSQL stores application state, accessed through Drizzle over Neon HTTP. The nine MCP tools use typed input and output schemas and call shared services. Genie calls the same `/mcp` handler through an in-process bridge with a short-lived bearer token. The bridge and model carry tool arguments and results. The commerce services and domain rules make the safety decisions. [MCP tools](src/mcp/tools.ts) · [MCP bridge](src/agent/mcp-bridge.ts)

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

The model sees eight tools. The server keeps `place_order` outside that set and calls it after the approval gate accepts an explicit confirmation. Database-backed `chat_sessions` store pending confirmations and tighten-only constraints across reloads and serverless cold starts. New safety constraints invalidate the pending preview.

`user_taste_profile` stores one hidden summary per user with dish, restaurant, and cuisine rankings plus quantity-weighted average unit price. Successful placements and cancellations refresh it after the commerce commit. Recommendations read committed history when the summary is missing or stale, then check current catalogue, profile, and chat constraints. Chat projects verified tool matches into `uiCards` and sends card mutations through the cart API. [Taste profile](src/services/taste-profile.ts) · [Migration](src/db/migrations/0001_user_taste_profile.sql)

An order above ₹2,000 requires a distinct second confirmation. The first acknowledgement sets the prompt flag through a compare-and-set update. Durable `requestId` deduplication replays a completed response and prevents a retry of the first acknowledgement from becoming the second. External MCP callers use the separate tool contract with a valid confirmation ID and, above ₹2,000, `high_value_ack: true`. [Approval rules](src/domain/approval.ts) · [Chat session service](src/services/chat-session.ts) · [Chat route](src/app/api/chat/route.ts)

The router targets zero-cost operation. The default chain is `gemini-3.5-flash-lite`, `gemini-3.8-flash`, Groq `openai/gpt-oss-120b`, then the deterministic offline parser. The primary model retries once on rate limits or temporary unavailability. Failover preserves completed tool results, and subsequent steps resume from the last successful provider and model. Chat metadata includes the selected model and sanitized fallback reasons. The offline evaluation clears both provider keys. [Model router](src/agent/llm-router.ts) · [Evaluation runner](scripts/eval.ts)

## Trade-offs and production next steps

| Decision | Consequence and next step |
| --- | --- |
| Budget Option B | An explicit `max_total` can raise the cart cap above the profile default. Cart and preview display a warning. A future tighten-only policy would change this contract. |
| Per-instance rate limits | In-memory counters are local to each serverless instance. Redis or Upstash would enforce shared limits across instances. |
| Per-order token spend limit | A token limit caps individual orders. A cumulative rolling limit would require durable spend accounting. |
| Search pagination | The cursor anchors to a restaurant ID in the current sorted result. An `is_open` change can reorder the next page, so restart the search if the page shifts. Stable pagination across updates would require a snapshot or versioned cursor. |

## Data model

All tables and constraints below follow [the Drizzle schema](src/db/schema.ts). IDs are UUID primary keys except restaurant and dish string IDs and the profile user key.

| Table | Keys and relationships |
| --- | --- |
| users | UUID primary key; unique email; is_eval flags isolated synthetic users |
| sessions | UUID key; user_id references users with cascade deletion; unique token_hash |
| profiles | user_id is primary key and cascading users reference; diet check enforces the four profile diets |
| api_tokens | UUID key; cascading user_id reference; unique token_hash; expiry, revocation and spend limit |
| restaurants | String primary key; city/cuisine index; description_raw retained in storage |
| dishes | String primary key; restaurant_id cascades from restaurants; positive price and valid veg_type checks |
| carts | UUID key; unique cascading user_id; restaurant reference; version and persisted safety limits |
| cart_items | UUID key; cascading cart_id; dish_id and added_by user references; unique cart/dish pair; quantity 1–20 check |
| confirmations | UUID key; user_id and cart_id references; snapshot_hash, cart_version, expiry, used_at, address, max_eta_minutes; order_id stores the placed order identifier |
| orders | UUID key; user and restaurant references; valid status check and user/placed-time index |
| order_items | UUID key; cascading order_id; dish ID, name, unit price and quantity snapshots |
| order_events | UUID key; cascading order_id; status and event time |
| audit_log | UUID key; user/token identifiers are plain columns; tool, outcome, reason and duration |
| group_sessions | UUID key; cart and host references; unique share_token_hash; reserved schema for group orders |
| chat_sessions | UUID key; cascading user_id; persisted constraints, pending approval state and timestamps |
| chat_messages | UUID key; cascading session_id; user/assistant role check; content and bounded trace JSON |

The confirmation table is named confirmations in SQL. Its snapshot_hash implements the order-confirmation contract. Eval cleanup explicitly deletes audit rows, confirmations, orders and carts before users. Order children cascade from orders; sessions, tokens, profiles and chat sessions cascade from users; messages cascade from chat sessions. Explicit deletion covers references such as cart_items.added_by and non-cascading ownership columns. Cleanup verifies the tracked identities and related rows are gone.

## Additional agent and reviewer flows

The server-side order-claim guard in src/agent/genie.ts replaces unsupported placement claims in free-form model replies with a preview-and-confirm reminder. It preserves negated explanations and conditional guidance. Pattern matching has language coverage limits. Server approval still controls the placement operation.

G2 derives preference memory from the caller’s non-cancelled orders. GET /api/suggestions ranks by distinct order frequency and recency and filters each candidate through current profile, availability and domain rules. Relevant Genie turns receive a concise user-scoped summary.

G3 shares EventSource lifecycle handling through src/components/orders/useOrderEvents.ts. The tracker and chat subscribe to /api/orders/[id]/events, show reconnect state, and close at terminal delivery or cancellation. Successful placement records placedOrderId in the saved chat response for reload hydration.

POST /api/demo creates a non-loginable is_eval account, a normal DB-backed session and a safe default profile in one database batch. The endpoint checks origin, limits each IP to ten requests/minute and returns a session cookie.

For long-running deployments, a scheduled job could prune stale isolated demo accounts marked is_eval and their associated data.

Hinglish normalization maps common search, spice, budget, exclusion and tracking phrases to the same tool arguments. Existing canonical allergen extraction handles exclusions; explicit approval remains subject to the shared approval state machine.
