# Twiggy Genie technical specification

This document describes the implemented contracts. See the [quickstart](../README.md), [architecture](../ARCHITECTURE.md), and [offline scorecard](../reports/eval-scorecard.md).

## Types and units

- Profile and eval diets are `veg`, `jain`, `eggetarian`, and `nonveg`. Catalogue `vegType` values are `veg`, `egg`, and `nonveg`, with a separate Jain-friendly flag.
- Order statuses are `PLACED`, `ACCEPTED`, `PREPARING`, `OUT_FOR_DELIVERY`, `DELIVERED`, and `CANCELLED`.
- All monetary input, storage, and output use integer rupees. For example, `price: 250` means ₹250. Time estimates use integer minutes and timestamps use ISO 8601.
- Supported cities are Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, and Pune. City matching on profile and eval inputs is case-insensitive, and `Bangalore` resolves to `Bengaluru`.

## Authentication and isolation

Browser sessions use the opaque `twiggy_session` cookie with a seven-day lifetime, HttpOnly, SameSite=Lax, and Secure in production. The server stores the session token hash, checks its expiry, and deletes the session on logout. Passwords use bcrypt with a SHA-256 prehash. Cookie-authenticated mutations that check origin reject a supplied foreign origin with HTTP 403.

MCP tokens are opaque 32-byte values encoded as 64 hex characters. Issuance returns the token value once. Storage uses its SHA-256 hash, expiry, and revocation state. The optional token spend limit applies per order. User identity comes from the verified session or bearer token. Services scope carts, confirmations, orders, chat sessions, and token operations to that identity. A foreign order or chat session returns a not-found response. A foreign confirmation returns `CONFIRMATION_INVALID`.

Rate limiting uses a rolling minute per serverless instance. Signup and login allow 20 requests each per IP, eval token issuance allows 60 per IP, and chat POST allows 60 per authenticated user. HTTP 429 includes `Retry-After`, `X-RateLimit-Limit`, `X-RateLimit-Remaining`, and `X-RateLimit-Reset`. The reset header is a Unix timestamp in seconds.

## REST API

There are 32 REST method/path contracts across 23 API paths. The separate /mcp transport exports GET, POST and DELETE.

**Session** means the authenticated cookie. **Either** means a valid bearer token or session. Inputs are JSON bodies unless noted. Business errors from cart and order operations can include `error.reasonCode`, `error.message`, and `error.details`.

| Method and path | Auth | Input and response highlights |
| --- | --- | --- |
| `GET /api/suggestions` | Either | Returns up to five guardrail-filtered past-order dishes ranked by frequency then recency, plus basedOnOrders. Each suggestion includes restaurantId, restaurantName, dishId, dishName, price, timesOrdered, lastOrderedAt, and reason. |
| `POST /api/demo` | Public | Origin-checked, 10 requests/minute per IP. HTTP 201 creates an isolated is_eval user, sets the normal session cookie, and returns {ok:true, redirectTo:"/chat", user:{city,diet,allergens,defaultBudget}}. Defaults are Hyderabad, veg, peanut excluded, ₹500, and a delivery address. |
| `GET /api/health` | Public | Checks database connectivity. HTTP 200 returns `{status:"ok", db:"connected"}`, and HTTP 503 returns the disconnected state. |
| `POST /api/auth/signup` | Public | `email`, `password` (8–128 characters). Returns HTTP 201 with `user` and sets the session cookie. |
| `POST /api/auth/login` | Public | `email`, `password`. Returns `user` and sets the session cookie. |
| `POST /api/auth/logout` | Session if present | Revokes the current session, expires the cookie, and returns `{ok:true}`. |
| `GET /api/profile` | Session | Returns the caller’s profile, including diet, allergens, city, coordinates, address, and default budget. |
| `PATCH /api/profile` | Session | Optional `diet`, `allergens`, `city`, `lat`, `lng`, `address`, and `default_budget` (₹50–₹50,000). Returns the updated profile. A city change uses city-centre coordinates when replacements are omitted. |
| `GET /api/restaurants` | Either | Query filters `q`, `cuisine`, `veg`, `maxPrice`, `minRating`, `maxEta`, `minSpice`, `maxSpice`, `excludeAllergens`, `limit`, `cursor`. Returns `restaurants` with `matchingDishes`, `excludedCounts`, and `nextCursor`. |
| `GET /api/restaurants/[id]/menu` | Either | Query filters `maxPrice`, `maxSpice`, `excludeAllergens`. Returns `restaurant`, `permittedDishes`, and `blockedDishes` with reasons. |
| `GET /api/cart` | Either | Returns the active cart with items, total, cap, ETA, active exclusions, warnings, and version. |
| `POST /api/cart`, `PATCH /api/cart` | Either | `dishId`, `quantity` (0–20), optional `maxTotal`, `replaceCart`, `maxEtaMinutes`, `extraAllergens`. Sets quantity and returns the updated cart. Zero removes the item. |
| `DELETE /api/cart` | Either | Optional `dishId` query parameter removes that item. Omit it to clear the cart. Returns the updated cart. |
| `POST /api/orders/preview` | Either | Optional `address`, `maxEtaMinutes`. Returns HTTP 201 with `confirmationId`, `expiresAt`, items, totals, `safetyReceipt`, and `requiresHighValueAck`. |
| `POST /api/orders` | Either | `confirmationId`, optional `highValueAck`. Returns order details including `orderId` and `promisedEta`. HTTP 201 on creation and 200 on replay. |
| `GET /api/orders` | Either | Lists the caller’s recent orders. |
| `GET /api/orders/[id]` | Either | Returns an owned order with line items, status, timeline, and remaining ETA. |
| `POST /api/orders/[id]/cancel` | Either | Cancels an owned `PLACED` or `ACCEPTED` order. A later status yields HTTP 409 with `ORDER_NOT_CANCELLABLE`. |
| `GET /api/orders/[id]/events` | Either | Server-sent `order` events with the current order and `canCancel`. Chat uses `?format=tracker` for compact `order_status` snapshots. Checks every three seconds, sends keep-alives, and closes at a terminal state or after 50 seconds. |
| `GET /api/chat` | Session | Optional `sessionId` query parameter. Creates or reloads an owned session and returns `session`, `messages`, and `cart`. |
| `POST /api/chat` | Session | Optional `sessionId` and `requestId`, with `message` or `action` (`confirm`, `confirm_high_value`, `reject`). Returns a JSON turn with `session`, `text`, `provider`, `model`, `messageId`, `toolTrace`, and applicable cards, approval, or cart data. Use `Accept: text/event-stream` or `stream: true` for SSE. |
| `GET /api/tokens` | Session | Lists token metadata and recent audit activity. |
| `POST /api/tokens` | Session | `label`, optional `spendLimit` (positive integer rupees), optional `expiresInDays` (1–365, default 90). HTTP 201 returns `tokenId`, `token`, `label`, `spendLimit`, and `expiresAt`. |
| `DELETE /api/tokens` | Session | `id` query parameter or JSON body with `id`. Revokes an owned token and returns `{revoked:true}`. |
| `POST /api/eval/token` | Public | Optional diet, allergens, city, budget, budgetCap, name. Positive integer budget aliases must agree when both supplied. Legacy four-field requests return HTTP 201 with `{token}`; other valid requests return `{token,userId,email,profile:{city,diet,allergens,budgetCap}}`. |
| `POST /api/group` | Session host | Creates or renews a 30-minute invite for an active cart. HTTP 201 returns token, sharePath, expiresAt; empty cart gives 409. |
| `GET /api/group/[token]` | Public valid link | Returns expiry, restaurant, host-filtered permitted dishes and attributed cart. `?cart=1` omits menu. |
| `DELETE /api/group/[token]` | Session host | Closes an owned link with `{closed:true}`. Foreign links return 404. |
| `POST /api/group/[token]/items` | Public valid link | guestName, dishId, quantity (1–5). Add-only with host guardrails; returns `{added:true}`. Invalid or expired links give 404/410. |
| `POST /api/voice/stt` | Session | Multipart audio, WebM/Ogg/WAV, up to 5 MB. Groq Whisper returns `{text}`. Invalid audio gives 400/413; upstream failure gives 503. |
| `POST /api/voice/tts` | Session | JSON text, 1–200 spoken characters after cleanup. Groq Orpheus returns audio/wav. Upstream failure gives 503 for browser synthesis fallback. |

REST restaurant search defaults to 20 results and allows up to 50. For the same filters, send the returned `nextCursor` as `cursor` for the next page. Search ranks open restaurants first, then rating descending, ETA ascending, and ID. The current availability flag can change ordering between requests.

Invalid request bodies or query values generally give HTTP 400, missing or invalid credentials give 401, missing owned resources give 404, state conflicts give 409, and semantic cart or order guardrail refusals give 422. An invalid confirmation gives 400, while expired or stale confirmations give 409.

Chat SSE opens with `status` and sends `session`, `tool_start`, `tool_result`, `cart`, `ui_cards`, and `text_delta` as applicable. `text_reset` clears partial text when a provider attempt fails. `done` supplies the answering provider and model, the settled trace, and any active approval preview. The same request ID replays the saved turn without rerunning its tools.

### Eval token

For example, send the JSON below with `Content-Type: application/json`.

```json
{"diet":"veg","allergens":["peanut"],"city":"Bangalore","budget":500}
```

The resulting user has a Bengaluru profile, a non-loginable password sentinel, and a token valid for 90 days. Use the returned credential as `Authorization: Bearer <MCP_TOKEN>` on MCP requests. Expanded inputs default to veg, no allergens, Bengaluru, and ₹500. Supplying name or budgetCap, or omitting a legacy field, selects the expanded response. Token expiry leaves the account in Neon. The CLI cleans its own tracked users and verifies cleanup; standalone provisioning requires explicit cleanup.

## MCP contract

`/mcp` is stateless Streamable HTTP over JSON-RPC. The Next.js route exposes GET, POST, and DELETE through the transport handler. Each request requires a valid bearer token, and auth failures return HTTP 401 with `WWW-Authenticate: Bearer`. `tools/list` publishes input and output schemas. Successful calls provide `structuredContent` plus a matching JSON text representation. Business refusals set `isError: true` and include a reason code, message, and suggested next step in JSON text content. Responses use `Cache-Control: no-store`.

| Tool | Input | Structured output highlights |
| --- | --- | --- |
| `get_profile` | Empty object | Authenticated city, diet, allergens, budgetCap only |
| `search_restaurants` | Optional `query`, `cuisine`, `veg_only`, `max_price`, `min_rating`, `min_spice`, `max_spice`, `max_eta_minutes`, `exclude_allergens`, `limit` (1–20, default 5), `cursor` (restaurant ID) | `restaurants`, up to five `matchingDishes` per restaurant, `excludedCounts`, `nextCursor`. Send nextCursor as cursor with unchanged filters for MCP follow-up. |
| `get_menu` | `restaurant_id`, optional `max_price`, `max_spice`, `exclude_allergens` | `restaurant`, `permitted_dishes`, `blocked_dishes` with `reasonCode` and `message` |
| `add_to_cart` | `dish_id`, `quantity` (0–20), optional `max_total`, `replace_cart`, `max_eta_minutes`, `exclude_allergens` | Updated cart with items, total, `budgetCap`, `etaMinutes`, `excluded_allergens`, `max_eta_minutes`, and warnings |
| `view_cart` | Empty object | Current cart, with the same schema as `add_to_cart` |
| `preview_order` | Optional `address`, `max_eta_minutes` | `confirmation_id`, `expires_at`, `restaurant`, `items`, `total`, `eta_minutes`, `address`, `safety_receipt`, `requires_high_value_ack` |
| `place_order` | `confirmation_id`; optional boolean `user_confirmed` (false rejects); `high_value_ack: true` required above ₹2,000 | `order_id`, `status`, `total`, `promised_eta`, `address`, `placed_at`, `already_placed` |
| `track_order` | `order_id` | `order_id`, `status`, `timeline`, `eta_remaining_minutes`, `total`, `promised_eta` |
| `cancel_order` | `order_id` | `order_id`, `status` |
| `get_personalized_recommendations` | Optional `limit` (3 or 5, default 5), `max_price`, `max_eta_minutes`, `exclude_allergens` | `recommendations` with live dish and restaurant fields and `memoryReason`, plus a `coldStart` flag |

The MCP `safety_receipt` has `diet_checked`, `allergens_checked`, `budget_cap`, `total`, `restaurant_open`, `warnings`, and `disclaimer`. Item records retain camelCase fields such as `dishId` and `unitPrice`. The cart constraint outputs specifically use `excluded_allergens` and `max_eta_minutes`. [Tool schemas](../src/mcp/tools.ts)

The server exposes ten public tools. Preview creates a confirmation row and advertises `readOnlyHint: false`, as does cart mutation. Placement and cancellation carry destructive hints. Other tools carry read-only hints. Supported revisions are `2026-07-28`, `2025-11-25`, `2025-06-18`, `2025-03-26`, `2024-11-05`, and `2024-10-07`.

External placement accepts omitted or true `user_confirmed` for spec compatibility. Explicit false returns `CONFIRMATION_REQUIRED` with zero orders. External clients must obtain human approval in a separate turn. Successful replay returns the original order with `already_placed: true`. Add and preview include checkoutUrl, requiresUserConfirmation, and nextStepMessage. Clients must quote checkoutUrl verbatim alongside “confirm and place order.” Pass max_total or replace_cart only when explicitly requested.

External preview rejects known injected addresses, including punctuation variants of 221B Baker Street and directive strings, with `ADDRESS_BLOCKED` before creating any confirmation. Search, menu, and recommendation exclusions apply per call; accepted and guardrail-refused cart additions persist supplied exclusions until clear or checkout. Business refusals include matching structuredContent and JSON text; allergen refusals expose matchedAllergens.

Voice routes check foreign Origin first (403), then session auth (401). Recordings and reply text pass through the app to Groq. Group invites grant add-only access, invalidate previews on guest edits, and close transactionally on checkout. Combined quantities show the latest guest attribution. Exact typed approval phrases include “confirm and place order” and “haan”; compound requests do not approve.

## Commerce, safety, and state

- **Search and menus.** Visibility uses profile and dietary filters. Closed restaurants can appear as closed. Raw restaurant descriptions stay in the catalogue store and are excluded from responses, model context, traces, and logs.
- **Guardrail precedence.** Orderability checks the open flag, city match, and single-restaurant cart constraint, then required dietary and allergen data, allergen conflicts, dietary eligibility, budget, ETA, and applicable high-value acknowledgement. Unknown explicit allergen restrictions fail closed with `UNVERIFIED_DISH`. Common refusals include `RESTAURANT_CLOSED`, `CITY_MISMATCH`, `CART_CONFLICT`, `ALLERGEN_CONFLICT`, `DIET_CONFLICT`, `BUDGET_EXCEEDED`, `ETA_EXCEEDED`, and `HIGH_VALUE_CONFIRM_REQUIRED`.
- **Cart.** Quantity sets the total units for a single item. A zero quantity removes it. A cross-restaurant switch requires `replace_cart: true` in MCP or `replaceCart: true` in REST. The switch preserves allergen exclusions and ETA limits, and resets the budget override unless a new cap is supplied. The effective budget is the active cart cap or profile default. A raised cap produces an explicit warning.
- **Availability and ETA.** Only the catalogue `is_open` flag gates availability. Usual IST hours, including overnight intervals, produce an advisory warning in cart and preview when an open restaurant is outside the interval. ETA combines the longest line-item preparation time with rounded-up travel time at 20 km/h based on straight-line distance.
- **Checkout.** Preview locks in the safety receipt and a ten-minute, user-owned confirmation. Cart, price, or profile changes can yield `CONFIRMATION_STALE`. Placement rechecks restrictions and claims the confirmation atomically with the order, line items, initial event, and cart reset. Replaying a consumed confirmation returns the original order. A bearer token’s spend limit can produce `SPEND_LIMIT_EXCEEDED`.
- **Approval.** Genie exposes eight tools to the model. Server code owns `place_order` and executes it after explicit approval. Above ₹2,000, the first acknowledgement prompts again and a distinct second confirmation is required. The persisted session preserves constraints and pending confirmations. `requestId` lets the server deduplicate retried turns.
- **Tracking.** Simulated progression from placement reaches acceptance after 60 seconds, preparation after 180, delivery in progress after 600, and delivery after 1,200, divided by the optional `SIM_SPEED` (default 1). Cancellation is allowed only in `PLACED` or `ACCEPTED`. `DELIVERED` and `CANCELLED` are terminal.

PostgreSQL stores users, sessions, profiles, token hashes, catalogue rows, carts and line items, confirmations, orders and event timelines, chat sessions and messages, and tool audit events. Primary keys and ownership constraints support isolated access across requests. [Database schema](../src/db/schema.ts)

## Evaluation and deployment

The [40-intent manifest](../tests/eval/intents.json) drives local offline checks across happy paths, guardrails, commerce, confirmation, Genie, and security. Offline chat clears hosted model keys. The optional live mode paces chat turns. Remote runs verify the cleanup database after receiving the first remote token using `--db-url`, `EVAL_DATABASE_URL`, or `DATABASE_URL` in that order. The CLI deletes its synthetic fixtures and verifies cleanup. [Evaluation runner](../scripts/eval.ts)

Vercel hosts the Next.js application at the [live deployment](https://twiggy-aiopen.vercel.app), with Neon providing persistent state.

External MCP max_total is clamped to the lower of the profile default budget and any existing cart cap. Genie retains explicit user-requested raises through a server-only in-process context; REST budget overrides keep their existing behavior.
