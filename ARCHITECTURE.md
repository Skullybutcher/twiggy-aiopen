# Twiggy Genie architecture

Next.js App Router serves the browser UI, REST routes, and the stateless Streamable HTTP MCP endpoint. Neon PostgreSQL stores application state, accessed through Drizzle over Neon HTTP. The ten public MCP tools use typed input and output schemas and call shared services. Genie calls the same `/mcp` handler through an in-process bridge with a short-lived bearer token. The bridge and model carry tool arguments and results. The commerce services and domain rules make the safety decisions. [MCP tools](src/mcp/tools.ts) · [MCP bridge](src/agent/mcp-bridge.ts)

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

## MCP contracts after the final audit update

The ten public external tools are `get_profile`, `search_restaurants`, `get_menu`, `get_personalized_recommendations`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, and `cancel_order`.

The eight Genie LLM tools are `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `track_order`, `cancel_order`, and `get_personalized_recommendations`. Only server code calls placement after the chat approval gate, supplying `user_confirmed: true`. [Allowlist and approval bridge](src/agent/mcp-bridge.ts)

The installed handler supports modern revision `2026-07-28` and legacy revisions `2025-11-25`, `2025-06-18`, `2025-03-26`, `2024-11-05`, and `2024-10-07`. Integration discovery exercises `2025-06-18` and `2026-07-28`. [Route](src/app/mcp/route.ts) · [Tests](tests/integration/mcp.test.ts)

External `exclude_allergens` applies per call to search, menu, and recommendations. Accepted and guardrail-refused `add_to_cart` calls union supplied exclusions into the cart and enforce them on subsequent cart actions, preview, and placement until clear or checkout.

Phase 3a (`25277da`) rejects known injected addresses such as `221B Baker Street` and directive strings with `ADDRESS_BLOCKED` before creating a confirmation. Genie's explicit user-typed address check remains in its agent layer. The MCP rejection also applies to calls from the in-process bridge.

The final audit update makes `user_confirmed` optional for external spec compatibility, superseding Phase 3b (`79d57b9`). Omitted and true values allow normal placement checks; explicit false returns `CONFIRMATION_REQUIRED` with zero orders. Placement still requires a valid confirmation and `high_value_ack: true` above ₹2,000. A consumed confirmation retried with omitted or true user_confirmed returns the original order with `already_placed: true`. Add and preview descriptions require clients to quote `checkoutUrl` verbatim alongside “confirm and place order.” External clients remain responsible for a separate human approval turn. A true flag asserts that consent. Genie's LLM has no placement tool. [Tool contracts](src/mcp/tools.ts)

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

Standalone vague hunger statements such as “I am hungry,” “hungry,” and “bhook lagi hai” receive one clarifying question before provider routing, with zero tool calls. Explicit recommendations and preference filters trigger discovery immediately. Irreversible placement always waits for explicit confirmation.

The model sees eight tools. The server keeps `place_order` outside that set and calls it after the approval gate accepts an explicit confirmation. Database-backed `chat_sessions` store pending confirmations and tighten-only constraints across reloads and serverless cold starts. New safety constraints invalidate the pending preview.

`user_taste_profile` stores one hidden summary per user with dish, restaurant, and cuisine rankings plus quantity-weighted average unit price. Successful placements and cancellations refresh it after the commerce commit. Recommendations read committed history when the summary is missing or stale, then check current catalogue, profile, and chat constraints. Chat projects verified tool matches into `uiCards` and sends card mutations through the cart API. [Taste profile](src/services/taste-profile.ts) · [Migration](src/db/migrations/0001_user_taste_profile.sql)

An order above ₹2,000 requires a distinct second confirmation. The first acknowledgement sets the prompt flag through a compare-and-set update. Durable `requestId` deduplication replays a completed response and prevents a retry of the first acknowledgement from becoming the second. External MCP callers use the separate tool contract with a valid confirmation ID and, above ₹2,000, `high_value_ack: true`. [Approval rules](src/domain/approval.ts) · [Chat session service](src/services/chat-session.ts) · [Chat route](src/app/api/chat/route.ts)

The router targets zero-cost operation. The default chain is `gemini-3.5-flash-lite`, `gemini-3.8-flash`, Groq `openai/gpt-oss-120b`, then the deterministic offline parser. The primary model retries once on rate limits or temporary unavailability. Failover preserves completed tool results, and subsequent steps resume from the last successful provider and model. Chat metadata includes the selected model and sanitized fallback reasons. The offline evaluation clears both provider keys. [Model router](src/agent/llm-router.ts) · [Evaluation runner](scripts/eval.ts)

## Shared-link group ordering

The active Neon-backed `group_sessions` flow creates a 30-minute invite for the host's cart and restaurant. Guests use the link without an account and can only add quantities. Every addition enforces the host's saved guardrails and active cart constraints. Guest additions increment the cart version and invalidate old previews. Checkout closes links in the same transaction as order creation. Identical dishes combine quantities and show the latest guest's self-reported name. The host controls removal and checkout. [Group API](src/app/api/group/route.ts) · [Guest additions](src/app/api/group/%5Btoken%5D/items/route.ts) · [Group tests](tests/integration/group-cart.test.ts)

## Eval provisioning and cleanup

`POST /api/eval/token` creates a fresh non-loginable `is_eval` user without requiring a session cookie. Legacy four-field requests (`diet`, `allergens`, `city`, `budget`) return `{ token }`. Expanded requests using `budgetCap` or `name` return `{ token, userId, email, profile }`; profile contains city, diet, allergens, and budgetCap. Bangalore normalizes to Bengaluru. Eval bearer tokens expire after 90 days. Expiry leaves the account in Neon. The CLI tracks its own users, cleans them in `finally`, and verifies zero leftover rows. Standalone provisioning needs explicit cleanup. Remote evals verify that the cleanup DB matches the deployment. [Endpoint](src/app/api/eval/token/route.ts) · [Tokens](src/services/tokens.ts) · [Runner](scripts/eval.ts)

## Live Voice Mode

Authenticated routes forward recordings to Groq Whisper (`whisper-large-v3-turbo`) and spoken reply text to Groq Orpheus (`canopylabs/orpheus-v1-english`), with browser speech synthesis fallback. Audio and reply text pass through the app to Groq. Foreign Origin requests receive 403 before session auth can return 401. Live Mode stops microphone capture during playback to prevent echo, then resumes listening. An active preview and explicit multi-word approval such as “confirm order” are required; the chat voice check rejects bare “confirm.” Orders above ₹2,000 retain a second acknowledgement. [Overlay](src/components/LiveVoiceModal.tsx) · [Chat client](src/components/chat/GenieChatClient.tsx) · [STT](src/app/api/voice/stt/route.ts) · [TTS](src/app/api/voice/tts/route.ts)

## Trade-offs and production next steps

| Decision | Consequence and next step |
| --- | --- |
| Budget Option B | Genie explicit user-authorized raises and REST budget overrides can raise the cart cap above the profile default. External MCP max_total only tightens the cap. Cart and preview display a warning. A future tighten-only policy would change this contract. |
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
| group_sessions | UUID key; cart and host references; unique share_token_hash; active 30-minute add-only invites with expiry and closure timestamps |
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

Preview writes a confirmation row and advertises `readOnlyHint: false`. Exact typed approval phrases include “confirm and place order” and “haan”; compound requests still do not approve. The offline scorecard and JSON are refreshed and committed with this final audit update. [Offline scorecard](reports/eval-scorecard.md)

External MCP max_total is clamped to the lower of the profile default budget and any existing cart cap. Genie retains explicit user-requested raises through a server-only in-process context; REST budget overrides keep their existing behavior.
