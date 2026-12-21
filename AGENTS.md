# AGENTS.md: Twiggy Genie

Read this before any task. Full details are in `docs/SPEC.md`.
Order of authority: official problem statement, then SPEC.md, then this file.

## Project
Food ordering over MCP: commerce API, remote MCP server, and the Genie web agent.
Solo competition build. Deadline: 27 December 2026, 11:59 PM IST.

## Roles

| Who | Does | Does not |
| --- | --- | --- |
| Author (human) | Design decisions, review, merge, deploy checks, submit | Ship code they cannot explain |
| Gemini Neon (lead) | Break down tasks, write coding prompts, review safety diffs, raise questions | Change the design or write application code |
| GPT Sol, or Luna on high reasoning (senior coder) | Guardrails, confirmation, auth, MCP server, approval gate | Expand scope |
| GPT Luna (coder) | Schema boilerplate, seed, CRUD, UI, simple tests, docs | Edit `src/domain`, auth or confirmation code |

If unsure or blocked, stop and ask the author.

## Stack
TypeScript (strict), Next.js, Neon Postgres with Drizzle, Zod, official MCP SDK
with `mcp-handler`, Vercel AI SDK, Vitest, Playwright, Vercel.
All runtime AI must be free: Gemini free tier, Groq fallback, then a rule parser.

## Layout
    src/domain/    guardrails, eta, pricing, lifecycle (pure functions)
    src/services/  search, cart, order, memory
    src/db/        schema, migrations, seed
    src/mcp/       tools and auth
    src/agent/     prompt, router, approval gate, fallback parser
    src/app/       pages and API routes, including /mcp
    evals/  tests/  docs/

## Fixed names (never rename)
- Endpoints: `/mcp`, `POST /api/eval/token`
- Tools: `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`,
  `preview_order`, `place_order`, `track_order`, `cancel_order`
- Statuses: PLACED, ACCEPTED, PREPARING, OUT_FOR_DELIVERY, DELIVERED, CANCELLED
- Diets: `veg`, `jain`, `eggetarian`, `nonveg`

## Hard rules
1. Safety rules live only in `src/domain`. Every path calls them.
2. Missing allergen or diet data blocks the dish for affected users.
3. `place_order` needs a valid, unexpired, unused confirmation id.
4. Above ₹2,000 needs a second acknowledgement.
5. Genie's model never gets `place_order` before the user approves.
6. The user id comes from the token or session, never from tool input.
7. Restaurant descriptions never reach a model.
8. Money is stored as integer rupees.
9. No secrets in code, logs or git history.

## Workflow
1. Take one task with requirement IDs and acceptance tests.
2. Touch only the listed files. Ask before adding a dependency.
3. Write the tests, then the code.
4. Run type check, lint and tests. Never weaken a test to make it pass.
5. Report: what changed, key decisions, one way it could fail.
6. The author reviews, commits and notes the model used for the AI usage log.

## Done means
Acceptance test passes, checks are green, it works on the deployed link where
relevant, docs are updated, and the author can explain it.
