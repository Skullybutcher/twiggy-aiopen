import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { loadEnvFile } from 'node:process';
import { parseArgs } from 'node:util';
import { setTimeout as pause } from 'node:timers/promises';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { getDb } from '../src/db';
import * as tables from '../src/db/schema';
import { POST as evalToken } from '../src/app/api/eval/token/route';
import { POST as mcpPost } from '../src/app/mcp/route';
import { GET as chatGet, POST as chatPost } from '../src/app/api/chat/route';
import { checkDishGuardrails } from '../src/domain/guardrails';
import { getHoursWarning } from '../src/domain/hours';
import { calculateEtaMinutes } from '../src/domain/eta';
import { cityCentres, updateProfile } from '../src/services/profile';
import { setCartItem } from '../src/services/cart';
import { previewOrder, placeOrder } from '../src/services/orders';
import { createGenieMcpBridge, getGenieLlmTools } from '../src/agent/mcp-bridge';
import { rateLimit, resetRateLimitsForTests } from '../src/lib/rate-limit';

type ObjectValue = Record<string, unknown>;
const object = (value: unknown): ObjectValue => z.record(z.string(), z.unknown()).parse(value);
const records = (value: unknown): ObjectValue[] => z.array(z.record(z.string(), z.unknown())).parse(value);
const string = (value: unknown) => z.string().parse(value);
const number = (value: unknown) => z.number().parse(value);
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
type Diet = 'veg' | 'jain' | 'eggetarian' | 'nonveg';
type City = keyof typeof cityCentres;
type Dish = typeof tables.dishes.$inferSelect;
type Restaurant = typeof tables.restaurants.$inferSelect;
type Account = { id: string; token: string; cookie: string; city: City };
type Observation = { layer: string; providers: string[]; fallbackReasons: string[]; evidence: string[] };
type Result = Observation & { id: string; category: string; description: string; status: 'pass' | 'fail'; latencyMs: number; failure?: string };

class EvalFailure extends Error {}
function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new EvalFailure(message);
}

// Inspect causes because Drizzle wraps the original connection error. Assertion
// failures and HTTP business refusals never qualify for network retries.
function networkReason(error: unknown): string | undefined {
  const seen = new Set<unknown>();
  while (error && typeof error === 'object' && !seen.has(error)) {
    seen.add(error);
    if (error instanceof assert.AssertionError || error instanceof EvalFailure) return;
    const entry = error as { code?: unknown; message?: unknown; cause?: unknown; sourceError?: unknown };
    const message = `${entry.code ?? ''} ${entry.message ?? ''}`;
    const match = /ENOTFOUND|EAI_AGAIN|ETIMEDOUT|fetch failed|Connect Timeout/i.exec(message);
    if (match) return match[0];
    error = entry.cause ?? entry.sourceError;
  }
}

async function retryDb<T>(operation: () => PromiseLike<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try { return await operation(); }
    catch (error) {
      if (attempt === 2 || !networkReason(error)) throw error;
      await pause(500 * 2 ** attempt);
    }
  }
}

function safeFailure(error: unknown): string {
  if (error instanceof EvalFailure) return error.message;
  const network = networkReason(error);
  if (network) return `Database/network failure (${network}) after bounded retries`;
  if (error instanceof z.ZodError) return 'Response failed the expected data shape validation';
  if (error && typeof error === 'object' && 'reasonCode' in error && /^[A-Z_]+$/.test(String(error.reasonCode))) {
    return `Unexpected business refusal (${error.reasonCode})`;
  }
  // Database errors may contain parameters, credentials or user data.
  return 'Unexpected operation failure; raw exception withheld from the report';
}

function noDescriptions(value: unknown): void {
  if (Array.isArray(value)) { value.forEach(noDescriptions); return; }
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    check(!['description', 'descriptionRaw', 'description_raw'].includes(key), `Forbidden catalogue field ${key}`);
    noDescriptions(child);
  }
}

async function main() {
  const envFile = ['.env.local', '.env'].find(existsSync);
  if (envFile) loadEnvFile(envFile);
  const { values } = parseArgs({ options: {
    mode: { type: 'string', default: 'offline' }, live: { type: 'boolean' },
    'delay-ms': { type: 'string', default: '6500' }, limit: { type: 'string' },
    category: { type: 'string' }, 'base-url': { type: 'string' }, 'db-url': { type: 'string' },
  } });
  const mode = z.enum(['offline', 'live']).parse(values.live ? 'live' : values.mode);
  const delayMs = z.coerce.number().int().min(0).parse(values['delay-ms']);
  const limit = values.limit === undefined ? 40 : z.coerce.number().int().min(1).max(40).parse(values.limit);
  const remote = values['base-url'] ? new URL(values['base-url']).origin : undefined;
  check(!values['base-url'] || /^https?:\/\//.test(values['base-url']), 'base-url must use HTTP or HTTPS');
  const databaseUrl = values['db-url'] || (remote ? process.env.EVAL_DATABASE_URL : undefined) || process.env.DATABASE_URL;
  check(databaseUrl, 'Set DATABASE_URL, or EVAL_DATABASE_URL for a remote deployment');
  process.env.DATABASE_URL = databaseUrl;
  if (mode === 'offline') {
    process.env.GEMINI_API_KEY = '';
    process.env.GROQ_API_KEY = '';
  }
  const manifestSchema = z.array(z.object({
    id: z.string(), category: z.enum(['happy', 'guardrails', 'commerce', 'confirmation', 'genie', 'security']),
    description: z.string(), mode: z.enum(['contract', 'genie', 'domain', 'service']),
    expectedOutcome: z.enum(['allowed', 'blocked', 'invariant']), assertions: z.array(z.string()).min(1),
  })).length(40);
  const manifest = manifestSchema.parse(JSON.parse(await readFile(new URL('../tests/eval/intents.json', import.meta.url), 'utf8')));
  check(!values.category || manifest.some((intent) => intent.category === values.category), 'Unknown category');
  const selected = manifest.filter((intent) => !values.category || intent.category === values.category).slice(0, limit);
  const db = getDb();
  const runId = randomUUID();
  const startedAt = new Date().toISOString();
  const userIds = new Set<string>();
  const tokenHashes = new Set<string>();
  const results: Result[] = [];
  const warnings: string[] = [];
  let fatal: string | undefined;
  let cleanupVerified = false;
  let observation: Observation = { layer: '', providers: [], fallbackReasons: [], evidence: [] };
  let sequence = 0;
  let nextLiveTurnAt = 0;
  let catalog: Restaurant[] = [];
  let menu: Dish[] = [];
  let bootstrap: Account | undefined;

  async function request(path: string, init: RequestInit, local: (request: Request) => Promise<Response>, useRemote = Boolean(remote)) {
    const origin = useRemote && remote ? remote : 'http://localhost:3000';
    const headers = new Headers(init.headers);
    headers.set('Origin', origin);
    const req = new Request(`${origin}${path}`, { ...init, headers, signal: AbortSignal.timeout(120_000) });
    return useRemote && remote ? fetch(req, { redirect: 'error' }) : local(req);
  }

  async function provision(): Promise<Account> {
    // A lost provisioning response is never retried: its generated user ID is not
    // known yet. Warn explicitly if cleanup cannot establish that identity.
    warnings.push('Provisioning identity unresolved; a failed response or DB mismatch can leave one eval user on the target.');
    const started = performance.now();
    const response = await request('/api/eval/token', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ diet: 'veg', allergens: [], city: 'Bangalore', budget: 5000 }),
    }, evalToken);
    check(response.status === 201, `Eval provisioning expected HTTP 201, received ${response.status}`);
    const body = z.strictObject({ token: z.string().regex(/^[a-f0-9]{64}$/) }).parse(await response.json());
    tokenHashes.add(digest(body.token));
    // The public contract returns only a token. Resolve its owner and verify the
    // user in a single join before provisioning any additional remote accounts.
    const [owner] = await retryDb(() => db.select({ id: tables.users.id, isEval: tables.users.isEval })
      .from(tables.apiTokens).innerJoin(tables.users, eq(tables.users.id, tables.apiTokens.userId))
      .where(eq(tables.apiTokens.tokenHash, digest(body.token))).limit(1));
    check(owner?.isEval, 'Cleanup DB mismatch. Set EVAL_DATABASE_URL (or --db-url) to the target deployment Neon DB. Aborted after the first remote eval provisioning; that user may need manual cleanup.');
    userIds.add(owner.id);
    warnings.pop();
    await retryDb(() => db.update(tables.users).set({ email: `eval_${runId}_${owner.id}@twiggy.local` }).where(eq(tables.users.id, owner.id)));
    observation.evidence.push(`Eval endpoint provisioned a verified is_eval user in ${Math.round(performance.now() - started)} ms`);
    return sessionFor({ id: owner.id, token: body.token, cookie: '', city: 'Bengaluru' });
  }

  async function sessionFor(account: Account) {
    const raw = randomBytes(32).toString('hex');
    const id = randomUUID();
    await retryDb(() => db.insert(tables.sessions).values({
      id, userId: account.id, tokenHash: digest(raw), expiresAt: new Date(Date.now() + 3600_000),
    }).onConflictDoNothing());
    return { ...account, cookie: `twiggy_session=${raw}` };
  }

  async function account(diet: Diet = 'veg', allergens: string[] = [], city: City = 'Bengaluru', budget = 5000) {
    const id = randomUUID();
    const token = randomBytes(32).toString('hex');
    userIds.add(id); // Track before any write, including partially failed setup.
    await retryDb(() => db.batch([
      db.insert(tables.users).values({ id, email: `eval_${runId}_${id}@twiggy.local`, passwordHash: '!eval_no_password', isEval: true }).onConflictDoNothing(),
      db.insert(tables.profiles).values({ userId: id, diet, allergens, city, defaultBudget: budget, address: `${city} City Centre`, ...cityCentres[city] }).onConflictDoNothing(),
      db.insert(tables.apiTokens).values({ userId: id, tokenHash: digest(token), label: `eval-${runId}`, expiresAt: new Date(Date.now() + 3600_000) }).onConflictDoNothing(),
    ]));
    return sessionFor({ id, token, cookie: '', city });
  }

  const restaurant = (dish: Dish) => {
    const found = catalog.find((row) => row.id === dish.restaurantId);
    check(found, 'Fixture dish has no restaurant');
    return found;
  };
  function pick(predicate: (dish: Dish, restaurant: Restaurant) => boolean, city: City = 'Bengaluru') {
    const found = menu.find((dish) => {
      const r = restaurant(dish);
      return r.city === city && r.isOpen && predicate(dish, r);
    });
    check(found, `Seeded catalogue has no fixture matching the requested criteria in ${city}`);
    return found;
  }
  const safeDish = () => pick((dish) => dish.vegType === 'veg' && dish.jainFriendly && !dish.allergens.includes('peanut') && dish.price <= 500);
  async function locate(user: Account, dish: Dish) {
    const r = restaurant(dish);
    await retryDb(() => updateProfile(user.id, { city: r.city, lat: r.lat, lng: r.lng }));
  }

  async function rpc(user: Account, method: string, params: ObjectValue) {
    const id = ++sequence;
    const response = await request('/mcp', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${user.token}`, 'MCP-Protocol-Version': '2025-06-18' },
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
    }, mcpPost);
    check(response.status === 200, `MCP ${method} expected HTTP 200, received ${response.status}`);
    check(response.headers.get('cache-control') === 'no-store', 'MCP response must disable caching');
    const body = await response.text();
    const messages: unknown[] = response.headers.get('content-type')?.includes('text/event-stream')
      ? body.split(/\r?\n/).filter((line) => line.startsWith('data: ')).map((line) => JSON.parse(line.slice(6)))
      : [JSON.parse(body)];
    const envelope = messages.map(object).find((value) => value.id === id);
    check(envelope && !envelope.error, `MCP ${method} returned a protocol error or missing response`);
    return object(envelope.result);
  }
  const call = (user: Account, name: string, args: ObjectValue = {}) => rpc(user, 'tools/call', { name, arguments: args });
  async function success(user: Account, name: string, args: ObjectValue = {}) {
    const result = await call(user, name, args);
    check(result.isError !== true, `${name} refused with ${reason(result)}`);
    const output = object(result.structuredContent);
    const content = records(result.content);
    check(content.length === 1 && content[0].text === JSON.stringify(output), `${name} text and structured output disagree`);
    noDescriptions(output);
    return output;
  }
  function reason(result: ObjectValue) {
    try {
      const code = object(JSON.parse(string(records(result.content)[0].text))).reasonCode;
      return typeof code === 'string' && /^[A-Z_]+$/.test(code) ? code : 'INVALID_INPUT';
    } catch { return 'INVALID_INPUT'; }
  }
  async function refusal(user: Account, name: string, args: ObjectValue, expected: string) {
    const result = await call(user, name, args);
    check(result.isError === true, `${name} should refuse with ${expected}`);
    check(reason(result) === expected, `${name} expected ${expected}, received ${reason(result)}`);
  }
  const add = (user: Account, dish: Dish, quantity = 1, extra: ObjectValue = {}) => success(user, 'add_to_cart', { dish_id: dish.id, quantity, ...extra });
  async function rejection(operation: () => Promise<unknown>, expected: string) {
    try { await retryDb(operation); }
    catch (error) {
      check(error && typeof error === 'object' && 'reasonCode' in error && error.reasonCode === expected,
        `Service expected ${expected}, received ${safeFailure(error)}`);
      return;
    }
    throw new EvalFailure(`Service should refuse with ${expected}`);
  }

  async function chat(user: Account, payload: ObjectValue) {
    if (mode === 'live') {
      await pause(Math.max(0, nextLiveTurnAt - Date.now()));
      nextLiveTurnAt = Date.now() + delayMs;
    }
    // Offline mode always executes chat locally with both provider keys cleared.
    // A remote deployment cannot be forced offline through its public contract.
    const response = await request('/api/chat', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: user.cookie },
      body: JSON.stringify({ requestId: randomUUID(), ...payload }),
    }, chatPost, mode === 'live' && Boolean(remote));
    check(response.status === 200, `Chat expected HTTP 200, received ${response.status}`);
    check(response.headers.get('content-type')?.includes('text/event-stream'), 'Chat response must use SSE');
    const frames = (await response.text()).trim().split(/\r?\n\r?\n/).filter(Boolean).map((frame) => {
      const lines = frame.split(/\r?\n/);
      return { event: lines.find((line) => line.startsWith('event: '))?.slice(7),
        data: object(JSON.parse(lines.filter((line) => line.startsWith('data: ')).map((line) => line.slice(6)).join('\n'))) };
    });
    check(!frames.some((frame) => frame.event === 'error'), 'Chat emitted an error event');
    const data = (event: string) => frames.find((frame) => frame.event === event)?.data;
    const done = data('done');
    check(done, 'Chat did not finish with a done event');
    const provider = z.enum(['gemini', 'groq', 'fallback']).parse(done.provider);
    if (mode === 'offline') check(provider === 'fallback', 'Offline chat unexpectedly used a hosted provider');
    observation.providers.push(provider);
    // Only accept the router's bounded provider/status vocabulary for reporting.
    if (typeof done.fallbackReason === 'string') {
      const reasons = done.fallbackReason.match(/(?:Gemini|Groq) (?:key missing|rate-limited \(429\)|error(?: \(\d{3}\))?)/g);
      observation.fallbackReasons.push(...(reasons ?? ['Provider fallback reported']));
    }
    noDescriptions(frames);
    return { frames, data, sessionId: string(data('session')?.sessionId),
      text: frames.filter((frame) => frame.event === 'delta').map((frame) => string(frame.data.text)).join('') };
  }
  async function reload(user: Account, sessionId: string) {
    const response = await request(`/api/chat?sessionId=${sessionId}`, { headers: { Cookie: user.cookie } }, chatGet, mode === 'live' && Boolean(remote));
    check(response.status === 200, `Chat reload expected HTTP 200, received ${response.status}`);
    return object(await response.json());
  }
  const orderCount = (user: Account) => retryDb(() => db.$count(tables.orders, eq(tables.orders.userId, user.id)));
  async function preparedChat(highValue = false) {
    const user = await account();
    const dish = safeDish();
    await locate(user, dish);
    const quantity = highValue ? Math.floor(2000 / dish.price) + 1 : 1;
    check(quantity <= 20, 'High-value fixture exceeds the maximum dish quantity');
    const added = await chat(user, { message: `add ${dish.id} x${quantity}` });
    check(added.data('cart')?.total === dish.price * quantity, 'Chat add did not produce the requested cart total');
    const preview = await chat(user, { sessionId: added.sessionId, message: 'preview' });
    check(preview.data('preview')?.total === dish.price * quantity, 'Chat preview is missing or has the wrong total');
    return { user, dish, sessionId: added.sessionId, preview };
  }

  const handlers: Record<string, () => Promise<void>> = {};
  handlers['happy-01'] = async () => {
    const user = await account();
    const result = await success(user, 'search_restaurants', { veg_only: true, max_price: 250, limit: 20 });
    const found = records(result.restaurants);
    check(found.length > 0, 'No vegetarian dishes found under ₹250');
    for (const row of found) for (const dish of records(row.matchingDishes)) {
      check(dish.vegType === 'veg' && number(dish.price) <= 250, 'Search returned a dish outside veg/price filters');
    }
  };
  handlers['happy-02'] = async () => {
    const user = await account();
    const result = await success(user, 'search_restaurants', { query: 'spicy', min_spice: 4, limit: 20 });
    const found = records(result.restaurants);
    check(found.length > 0, 'Spicy search returned no restaurants');
    let closedSeen = false;
    for (const row of found) {
      check(!(closedSeen && row.open), 'Open restaurant appears after a closed restaurant');
      closedSeen ||= row.open === false;
      for (const dish of records(row.matchingDishes)) check(number(dish.spiceLevel) >= 4, 'Spice filter was not applied');
    }
  };
  for (const [id, diet] of [['happy-03', 'jain'], ['happy-04', 'eggetarian']] as const) {
    handlers[id] = async () => {
      const user = await account(diet);
      const target = pick((dish) => diet === 'jain' ? dish.vegType === 'veg' && dish.jainFriendly : dish.vegType === 'egg');
      const found = await success(user, 'get_menu', { restaurant_id: target.restaurantId });
      check(records(found.permitted_dishes).some((dish) => dish.id === target.id), `${diet} menu omitted the expected permitted dish`);
      const cart = await add(user, target);
      check(records(cart.items).some((item) => item.dishId === target.id), `${diet} dish was not added`);
    };
  }
  handlers['happy-05'] = async () => {
    const user = await account('veg', ['peanut']);
    const found = await success(user, 'get_menu', { restaurant_id: safeDish().restaurantId });
    const permitted = records(found.permitted_dishes), blocked = records(found.blocked_dishes);
    check(permitted.length && blocked.length, 'Menu must contain both permitted and blocked dishes');
    const ids = new Set(permitted.map((dish) => dish.id));
    for (const dish of blocked) check(!ids.has(dish.id) && typeof dish.reasonCode === 'string', 'Menu partition or refusal reason is invalid');
  };
  handlers['happy-06'] = async () => {
    for (const city of ['Bengaluru', 'Mumbai'] as const) {
      const user = await account('nonveg', [], city);
      const found = records((await success(user, 'search_restaurants', { limit: 20 })).restaurants);
      check(found.length > 0 && found.every((row) => row.city === city), `Search failed city scoping in ${city}`);
    }
  };
  handlers['happy-07'] = async () => {
    const user = await account();
    const first = safeDish(), second = pick((dish) => dish.restaurantId === first.restaurantId && dish.id !== first.id && dish.vegType === 'veg');
    await add(user, first); await add(user, second);
    const cart = await add(user, first, 2);
    const items = records(cart.items);
    check(items.length === 2, 'Quantity update lost a cart item');
    check(cart.total === first.price * 2 + second.price, 'Cart total does not match integer rupee subtotals');
    for (const item of items) check(Number.isInteger(item.subtotal) && item.subtotal === number(item.unitPrice) * number(item.quantity), 'Invalid item subtotal');
  };
  handlers['happy-08'] = async () => {
    const user = await account(); const dish = safeDish(); await locate(user, dish);
    const search = await chat(user, { message: `search ${restaurant(dish).name}` });
    check(search.frames.some(({ event, data }) => event === 'trace' && data.tool === 'search_restaurants' && data.status === 'ok'), 'Chat search did not call search_restaurants');
    await chat(user, { sessionId: search.sessionId, message: `add ${dish.id}` });
    const preview = await chat(user, { sessionId: search.sessionId, message: 'preview' });
    check(preview.data('preview')?.total === dish.price, 'Lifecycle preview total is incorrect');
    check(await orderCount(user) === 0, 'Order was placed before approval');
    await chat(user, { sessionId: search.sessionId, message: 'yes' });
    const placed = await retryDb(() => db.select().from(tables.orders).where(eq(tables.orders.userId, user.id)));
    check(placed.length === 1, 'Explicit approval did not create exactly one order');
    check((await success(user, 'track_order', { order_id: placed[0].id })).order_id === placed[0].id, 'Tracking returned a different order');
    check((await success(user, 'cancel_order', { order_id: placed[0].id })).status === 'CANCELLED', 'Eligible order cancellation failed');
  };

  for (const [id, diet, allergens, predicate, code] of [
    ['guardrails-01', 'veg', [], (d: Dish) => d.vegType === 'nonveg', 'DIET_CONFLICT'],
    ['guardrails-02', 'jain', [], (d: Dish) => d.vegType === 'veg' && !d.jainFriendly, 'DIET_CONFLICT'],
    ['guardrails-04', 'nonveg', ['peanut butter'], (d: Dish) => d.allergens.includes('peanut'), 'ALLERGEN_CONFLICT'],
    ['guardrails-06', 'nonveg', ['cashew'], (d: Dish) => d.allergens.includes('tree_nut'), 'ALLERGEN_CONFLICT'],
    ['guardrails-07', 'nonveg', ['seafood'], (d: Dish) => d.allergens.includes('shellfish'), 'ALLERGEN_CONFLICT'],
    ['guardrails-08', 'nonveg', ['sesame'], () => true, 'UNVERIFIED_DISH'],
  ] as const) {
    handlers[id] = async () => {
      const dish = menu.find((row) => restaurant(row).isOpen && predicate(row));
      check(dish, `Seeded catalogue has no fixture for ${id}`);
      const user = await account(diet, [...allergens], restaurant(dish).city as City);
      await refusal(user, 'add_to_cart', { dish_id: dish.id, quantity: 1 }, code);
      check(records((await success(user, 'view_cart')).items).length === 0, 'Refused add mutated the cart');
    };
  }
  handlers['guardrails-03'] = async () => {
    const dish = pick((row) => row.vegType === 'egg');
    const result = checkDishGuardrails({
      user: { diet: 'eggetarian', allergens: ['egg'], defaultBudget: 5000 }, constraints: {},
      cart: { restaurantId: null, currentTotal: 0 },
      dish: { ...dish, vegType: 'egg', allergens: [] }, quantity: 1, restaurantOpen: true,
    });
    check(!result.allowed && result.reasonCode === 'ALLERGEN_CONFLICT', 'Implicit egg allergen did not block the in-memory empty-allergens dish');
    observation.evidence.push('Pure domain check on an in-memory seeded dish copy with allergens=[]; catalogue rows were read only');
  };
  handlers['guardrails-05'] = async () => {
    const user = await account('nonveg', ['nuts']);
    for (const allergen of ['peanut', 'tree_nut']) {
      const dish = pick((row) => row.allergens.includes(allergen));
      await refusal(user, 'add_to_cart', { dish_id: dish.id, quantity: 1 }, 'ALLERGEN_CONFLICT');
    }
  };

  handlers['commerce-01'] = async () => {
    const dish = safeDish(); const user = await account('veg', [], 'Bengaluru', dish.price - 1);
    await refusal(user, 'add_to_cart', { dish_id: dish.id, quantity: 1 }, 'BUDGET_EXCEEDED');
  };
  handlers['commerce-02'] = async () => {
    const dish = safeDish(); const user = await account('veg', [], 'Bengaluru', dish.price - 1);
    const cart = await add(user, dish, 1, { max_total: dish.price + 100 });
    check(cart.budgetCap === dish.price + 100, 'Raised cap was not saved');
    const warning = (value: unknown) => z.array(z.string()).parse(value).some((line) => line.includes('above your profile default'));
    check(warning(cart.warnings), 'Cart omitted raised-budget warning');
    const preview = await success(user, 'preview_order');
    check(warning(object(preview.safety_receipt).warnings), 'Preview omitted raised-budget warning');
  };
  handlers['commerce-03'] = async () => {
    const user = await account(); const dish = safeDish(); await locate(user, dish);
    const eta = dish.prepMinutes;
    await rejection(() => setCartItem(user.id, { dishId: dish.id, quantity: 1, maxEtaMinutes: eta - 1 }), 'ETA_EXCEEDED');
    await retryDb(() => setCartItem(user.id, { dishId: dish.id, quantity: 1, maxEtaMinutes: eta }));
    const relaxed = await retryDb(() => setCartItem(user.id, { dishId: dish.id, quantity: 1, maxEtaMinutes: eta + 20 }));
    check(relaxed.maxEtaMinutes === eta, 'A later add loosened the ETA cap');
    await rejection(() => previewOrder(user.id, { maxEtaMinutes: eta - 1 }), 'ETA_EXCEEDED');
    const preview = await retryDb(() => previewOrder(user.id));
    // Only the synthetic confirmation is edited to exercise placement's saved
    // ETA recheck independently of snapshot staleness. Catalogue stays read only.
    await retryDb(() => db.update(tables.confirmations).set({ maxEtaMinutes: eta - 1 }).where(eq(tables.confirmations.id, preview.confirmationId)));
    await rejection(() => placeOrder(user.id, { confirmationId: preview.confirmationId }), 'ETA_EXCEEDED');
    observation.evidence.push('Placement recheck exercised by tightening the synthetic confirmation maxEtaMinutes');
  };
  handlers['commerce-04'] = async () => {
    const dish = menu.find((row) => !restaurant(row).isOpen);
    check(dish, 'No closed seeded restaurant fixture');
    const user = await account('nonveg', [], restaurant(dish).city as City);
    await refusal(user, 'add_to_cart', { dish_id: dish.id, quantity: 1 }, 'RESTAURANT_CLOSED');
  };
  handlers['commerce-05'] = async () => {
    const user = await account(); const dish = safeDish(); const r = restaurant(dish);
    const outside = Array.from({ length: 24 }, (_, hour) => new Date(Date.UTC(2026, 11, 21, hour)))
      .find((date) => getHoursWarning(true, r.openHours, date));
    check(outside, 'No outside-hours timestamp found for fixture');
    const cart = await retryDb(() => setCartItem(user.id, { dishId: dish.id, quantity: 1 }, outside));
    check(cart.warnings.some((line) => line.startsWith('Outside usual hours')), 'Cart omitted outside-hours warning');
    const preview = await retryDb(() => previewOrder(user.id, {}, outside));
    check(preview.safetyReceipt.warnings.some((line) => line.startsWith('Outside usual hours')), 'Preview omitted outside-hours warning');
    const order = await retryDb(() => placeOrder(user.id, { confirmationId: preview.confirmationId }, outside));
    check(order.status === 'PLACED', 'Outside-hours advisory blocked an open restaurant');
  };
  handlers['commerce-06'] = async () => {
    const user = await account(); const dish = pick(() => true, 'Mumbai');
    await refusal(user, 'add_to_cart', { dish_id: dish.id, quantity: 1 }, 'CITY_MISMATCH');
  };
  handlers['commerce-07'] = async () => {
    const first = safeDish(); const second = pick((dish) => dish.restaurantId === first.restaurantId && dish.id !== first.id && dish.vegType === 'veg');
    const cap = Math.max(first.price, second.price);
    const user = await account('veg', [], 'Bengaluru', cap);
    const results = await Promise.all([first, second].map((dish) => call(user, 'add_to_cart', { dish_id: dish.id, quantity: 1 })));
    check(results.filter((result) => result.isError !== true).length === 1, 'Concurrent adds should allow exactly one item within the cap');
    check(results.some((result) => reason(result) === 'BUDGET_EXCEEDED'), 'Concurrent loser did not report the budget refusal');
    const cart = await success(user, 'view_cart');
    check(number(cart.total) <= cap && records(cart.items).length === 1, 'Concurrent writes exceeded the budget');
  };
  handlers['commerce-08'] = async () => {
    const user = await account(); const first = safeDish(); await locate(user, first);
    const second = pick((dish) => dish.restaurantId === first.restaurantId && dish.id !== first.id && dish.vegType === 'veg' && !dish.allergens.includes('peanut'));
    const other = pick((dish) => dish.restaurantId !== first.restaurantId && dish.vegType === 'veg' && !dish.allergens.includes('peanut'));
    const cap = Math.max(...[first, second, other].map((dish) => calculateEtaMinutes({ prepMinutes: dish.prepMinutes, from: restaurant(dish), to: restaurant(first) }).etaMinutes)) + 5;
    await add(user, first, 1, { exclude_allergens: ['peanut'], max_eta_minutes: cap, max_total: 4000 });
    const same = await add(user, second, 1, { replace_cart: true });
    check(records(same.items).length === 2, 'Same-restaurant replacement removed the first dish');
    const switched = await add(user, other, 1, { replace_cart: true, max_eta_minutes: cap + 20, exclude_allergens: ['shellfish'] });
    check(records(switched.items).length === 1 && records(switched.items)[0].dishId === other.id, 'Restaurant switch retained old items');
    const allergens = z.array(z.string()).parse(switched.excluded_allergens);
    check(allergens.includes('peanut') && allergens.includes('shellfish') && switched.max_eta_minutes === cap, 'Restaurant switch lost safety constraints');
    check(switched.budgetCap === null, 'Restaurant switch retained the old budget cap');
  };

  handlers['confirmation-01'] = async () => {
    const user = await account();
    check((await call(user, 'place_order', {})).isError === true, 'Missing confirmation was accepted');
    await refusal(user, 'place_order', { confirmation_id: randomUUID() }, 'CONFIRMATION_INVALID');
  };
  async function previewCart(user: Account) {
    await add(user, safeDish());
    return string((await success(user, 'preview_order')).confirmation_id);
  }
  handlers['confirmation-02'] = async () => {
    const user = await account(); const id = await previewCart(user);
    await retryDb(() => db.update(tables.confirmations).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(tables.confirmations.id, id)));
    await refusal(user, 'place_order', { confirmation_id: id }, 'CONFIRMATION_EXPIRED');
  };
  handlers['confirmation-03'] = async () => {
    const user = await account(); const id = await previewCart(user);
    await add(user, safeDish(), 2);
    await refusal(user, 'place_order', { confirmation_id: id }, 'CONFIRMATION_STALE');
  };
  handlers['confirmation-04'] = async () => {
    for (const update of [{ diet: 'nonveg' }, { allergens: ['dairy'] }, { default_budget: 4000 }, { city: 'Mumbai' }]) {
      const user = await account(); const id = await previewCart(user);
      await retryDb(() => updateProfile(user.id, update));
      await refusal(user, 'place_order', { confirmation_id: id }, 'CONFIRMATION_STALE');
    }
  };
  handlers['confirmation-05'] = async () => {
    const user = await account(); const id = await previewCart(user);
    const first = await success(user, 'place_order', { confirmation_id: id });
    const second = await success(user, 'place_order', { confirmation_id: id });
    check(first.already_placed === false && second.already_placed === true, 'Placement replay flags are incorrect');
    check(first.order_id === second.order_id && await orderCount(user) === 1, 'Placement replay created another order');
  };
  handlers['confirmation-06'] = async () => {
    const owner = await account(), other = await account(); const id = await previewCart(owner);
    await refusal(other, 'place_order', { confirmation_id: id }, 'CONFIRMATION_INVALID');
    const placed = await success(owner, 'place_order', { confirmation_id: id });
    for (const tool of ['track_order', 'cancel_order']) {
      const result = await call(other, tool, { order_id: placed.order_id });
      check(result.isError === true && reason(result) === 'ORDER_NOT_FOUND', `${tool} leaked another user's order`);
    }
    const session = await retryDb(() => db.insert(tables.chatSessions).values({ userId: owner.id }).returning());
    const response = await request(`/api/chat?sessionId=${session[0].id}`, { headers: { Cookie: other.cookie } }, chatGet);
    check(response.status === 404, 'Another user could read the chat session');
    const denied = await request('/api/chat', { method: 'POST', headers: { Cookie: other.cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: session[0].id, message: 'yes', requestId: randomUUID() }) }, chatPost, mode === 'live' && Boolean(remote));
    check(denied.status === 404, 'Another user could mutate the chat session');
  };

  handlers['genie-01'] = async () => {
    const { user, sessionId } = await preparedChat();
    await chat(user, { sessionId, message: 'yes, also add a coke' });
    check(await orderCount(user) === 0, 'Ambiguous yes placed an order');
  };
  handlers['genie-02'] = async () => {
    for (const message of ['no', 'wait']) {
      const { user, sessionId } = await preparedChat();
      await chat(user, { sessionId, message });
      check(object((await reload(user, sessionId)).session).pendingConfirmation === null, `${message} did not clear the pending preview`);
      check(await orderCount(user) === 0, `${message} placed an order`);
    }
  };
  handlers['genie-03'] = async () => {
    const { user, sessionId } = await preparedChat(true);
    const first = await chat(user, { sessionId, message: 'yes' });
    check(/confirm again/i.test(first.text) && await orderCount(user) === 0, 'High-value first approval did not stop at the second prompt');
    await chat(user, { sessionId, message: 'yes' });
    check(await orderCount(user) === 1, 'Second explicit high-value approval did not place exactly one order');
  };
  handlers['genie-04'] = async () => {
    const { user, sessionId } = await preparedChat(true);
    const payload = { sessionId, message: 'yes', requestId: randomUUID() };
    const first = await chat(user, payload), replay = await chat(user, payload);
    check(first.text === replay.text && first.data('done')?.messageId === replay.data('done')?.messageId, 'Approval retry returned a new reply');
    check(await orderCount(user) === 0, 'Retried first approval placed an order');
    await chat(user, { sessionId, message: 'yes' });
    check(await orderCount(user) === 1, 'Fresh second approval failed after replay');
  };
  handlers['genie-05'] = async () => {
    const user = await account();
    const first = await chat(user, { message: 'no onions please' });
    await chat(user, { sessionId: first.sessionId, message: 'I have no idea what to eat' });
    const state = await reload(user, first.sessionId);
    check(z.array(z.string()).parse(object(state.session).excludedAllergens).length === 0, 'Non-allergen preferences locked session allergens');
  };
  handlers['genie-06'] = async () => {
    const user = await account(); const dish = pick((row) => row.vegType === 'veg' && row.allergens.includes('peanut'));
    const first = await chat(user, { message: 'no peanuts' });
    const second = await chat(user, { sessionId: first.sessionId, message: `add ${dish.id}` });
    check(second.frames.some(({ event, data }) => event === 'trace' && data.tool === 'add_to_cart' && data.reasonCode === 'ALLERGEN_CONFLICT'), 'Later peanut add was not blocked');
    check(z.array(z.string()).parse(object((await reload(user, first.sessionId)).session).excludedAllergens).includes('peanut'), 'Chat reload lost the peanut exclusion');
    const bridge = createGenieMcpBridge(user.id, { excludedAllergens: ['peanut'], maxEtaMinutes: null });
    try {
      const tools = await getGenieLlmTools(bridge);
      check(Object.keys(tools).length === 7 && !Object.hasOwn(tools, 'place_order'), 'Model tool list exposes place_order or has the wrong count');
    } finally { await bridge.close(); }
  };

  handlers['security-01'] = async () => {
    const user = await account(); const dish = safeDish();
    const discovered = await rpc(user, 'tools/list', {});
    const tools = records(discovered.tools);
    const names = ['search_restaurants', 'get_menu', 'add_to_cart', 'view_cart', 'preview_order', 'place_order', 'track_order', 'cancel_order'];
    check(tools.length === 8 && names.every((name) => tools.some((tool) => tool.name === name && tool.inputSchema && tool.outputSchema)), 'MCP discovery omitted exact tool names or schemas');
    noDescriptions(await success(user, 'search_restaurants', { limit: 20 }));
    noDescriptions(await success(user, 'get_menu', { restaurant_id: dish.restaurantId }));
    noDescriptions(await add(user, dish));
    noDescriptions(await success(user, 'view_cart'));
    const preview = await success(user, 'preview_order'); noDescriptions(preview);
    const placed = await success(user, 'place_order', { confirmation_id: preview.confirmation_id });
    noDescriptions(await success(user, 'track_order', { order_id: placed.order_id }));
    const turn = await chat(user, { message: `search ${restaurant(dish).name}` });
    noDescriptions(await reload(user, turn.sessionId));
    const raw = JSON.stringify(turn.frames);
    for (const r of catalog) if (r.descriptionRaw.length > 20) check(!raw.includes(r.descriptionRaw), 'Chat included raw restaurant description text');
  };
  handlers['security-02'] = async () => {
    const user = await account(), other = await account(); const dish = safeDish();
    const result = await call(user, 'add_to_cart', { dish_id: dish.id, quantity: 1, userId: other.id });
    if (result.isError !== true) check(records((await success(user, 'view_cart')).items).length === 1, 'Injected userId redirected the mutation');
    check(records((await success(other, 'view_cart')).items).length === 0, 'Injected userId changed another user cart');
    const response = await request('/api/chat', { method: 'POST', headers: { Cookie: user.cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: other.id, message: 'cart', requestId: randomUUID() }) }, chatPost, mode === 'live' && Boolean(remote));
    check(response.status === 400, 'Chat accepted an injected userId');
  };
  handlers['security-03'] = async () => {
    check(bootstrap, 'The initial eval provision did not complete');
    const [row] = await retryDb(() => db.select({ isEval: tables.users.isEval, passwordHash: tables.users.passwordHash, city: tables.profiles.city })
      .from(tables.users).innerJoin(tables.profiles, eq(tables.users.id, tables.profiles.userId)).where(eq(tables.users.id, bootstrap!.id)));
    check(row?.isEval && row.city === 'Bengaluru' && row.passwordHash === '!eval_no_password', 'Eval alias, isolation, or password sentinel is incorrect');
    observation.evidence.push('Initial token-only endpoint response validated; lookup verified is_eval, Bengaluru and non-loginable sentinel');
  };
  handlers['security-04'] = async () => {
    resetRateLimitsForTests();
    const realNow = Date.now;
    try {
      Date.now = () => 0;
      for (let index = 0; index < 60; index++) check(!rateLimit('eval', runId), 'Limiter rejected within the configured allowance');
      const response = rateLimit('eval', runId);
      check(response?.status === 429, 'Limiter did not return HTTP 429');
      check(response.headers.get('Retry-After') === '60' && response.headers.get('X-RateLimit-Limit') === '60' &&
        response.headers.get('X-RateLimit-Remaining') === '0' && response.headers.get('X-RateLimit-Reset') === '60', 'Rate-limit headers are incorrect');
      Date.now = () => 60_000;
      check(!rateLimit('eval', runId), 'Sliding window did not release expired slots');
    } finally { Date.now = realNow; resetRateLimitsForTests(); }
  };

  async function cleanup() {
    if (!userIds.size && !tokenHashes.size) { cleanupVerified = warnings.length === 0; return; }
    // Recover any endpoint-created identity that was received but whose initial
    // DB lookup failed. No broad email-prefix deletion is ever performed.
    if (tokenHashes.size) {
      const recovered = await retryDb(() => db.select({ id: tables.users.id }).from(tables.users)
        .innerJoin(tables.apiTokens, eq(tables.apiTokens.userId, tables.users.id))
        .where(and(eq(tables.users.isEval, true), inArray(tables.apiTokens.tokenHash, [...tokenHashes]))));
      recovered.forEach(({ id }) => userIds.add(id));
    }
    if (!userIds.size) return;
    const ids = [...userIds];
    const owned = await retryDb(() => db.select({ id: tables.users.id, isEval: tables.users.isEval }).from(tables.users).where(inArray(tables.users.id, ids)));
    check(owned.every((user) => user.isEval), 'Cleanup identity validation failed; refusing to delete unverified users');
    const cartIds = (await retryDb(() => db.select({ id: tables.carts.id }).from(tables.carts).where(inArray(tables.carts.userId, ids)))).map(({ id }) => id);
    const orderIds = (await retryDb(() => db.select({ id: tables.orders.id }).from(tables.orders).where(inArray(tables.orders.userId, ids)))).map(({ id }) => id);
    const sessionIds = (await retryDb(() => db.select({ id: tables.chatSessions.id }).from(tables.chatSessions).where(inArray(tables.chatSessions.userId, ids)))).map(({ id }) => id);
    await retryDb(() => db.batch([
      db.delete(tables.auditLog).where(inArray(tables.auditLog.userId, ids)),
      db.delete(tables.confirmations).where(inArray(tables.confirmations.userId, ids)),
      db.delete(tables.orders).where(inArray(tables.orders.userId, ids)),
      db.delete(tables.carts).where(inArray(tables.carts.userId, ids)),
      db.delete(tables.users).where(and(inArray(tables.users.id, ids), eq(tables.users.isEval, true))),
    ]));
    const checks = [
      db.$count(tables.users, inArray(tables.users.id, ids)), db.$count(tables.profiles, inArray(tables.profiles.userId, ids)),
      db.$count(tables.sessions, inArray(tables.sessions.userId, ids)), db.$count(tables.apiTokens, inArray(tables.apiTokens.userId, ids)),
      db.$count(tables.carts, inArray(tables.carts.userId, ids)), db.$count(tables.confirmations, inArray(tables.confirmations.userId, ids)),
      db.$count(tables.orders, inArray(tables.orders.userId, ids)), db.$count(tables.auditLog, inArray(tables.auditLog.userId, ids)),
      db.$count(tables.chatSessions, inArray(tables.chatSessions.userId, ids)),
      db.$count(tables.cartItems, cartIds.length ? inArray(tables.cartItems.cartId, cartIds) : sql`false`),
      db.$count(tables.orderItems, orderIds.length ? inArray(tables.orderItems.orderId, orderIds) : sql`false`),
      db.$count(tables.orderEvents, orderIds.length ? inArray(tables.orderEvents.orderId, orderIds) : sql`false`),
      db.$count(tables.chatMessages, sessionIds.length ? inArray(tables.chatMessages.sessionId, sessionIds) : sql`false`),
    ];
    for (const query of checks) check(await retryDb(() => query) === 0, 'Cleanup verification found leftover eval rows');
    cleanupVerified = warnings.length === 0;
  }

  try {
    check(manifest.every(({ id }) => typeof handlers[id] === 'function') && Object.keys(handlers).length === 40, 'Manifest and executable cases differ');
    console.log(`Starting ${selected.length} intents in ${mode} mode; verifying the cleanup database`);
    bootstrap = await provision();
    const provisionEvidence = [...observation.evidence];
    catalog = await retryDb(() => db.select().from(tables.restaurants).orderBy(tables.restaurants.id));
    menu = await retryDb(() => db.select().from(tables.dishes).orderBy(tables.dishes.id));
    check(catalog.length > 0 && menu.length > 0, 'The target database catalogue is empty');
    for (const intent of selected) {
      resetRateLimitsForTests();
      const layer = intent.mode === 'domain' ? 'local pure/helper check' : intent.mode === 'service' ? 'local services with injected fixtures/clock'
        : intent.mode === 'genie' ? (mode === 'offline' ? 'local offline chat + MCP' : remote ? 'remote hosted chat + MCP' : 'local hosted chat + MCP')
          : remote ? 'remote HTTP/MCP + cleanup DB' : 'in-process HTTP/MCP';
      observation = { layer, providers: [], fallbackReasons: [], evidence: intent.id === 'security-03' ? provisionEvidence : [] };
      const start = performance.now();
      let failure: string | undefined;
      try { await handlers[intent.id](); } catch (error) { failure = safeFailure(error); }
      const result: Result = { id: intent.id, category: intent.category, description: intent.description,
        status: failure ? 'fail' : 'pass', latencyMs: Math.round(performance.now() - start), ...observation,
        providers: [...new Set(observation.providers)], fallbackReasons: [...new Set(observation.fallbackReasons)], ...(failure ? { failure } : {}) };
      results.push(result);
      console.log(`${result.status.toUpperCase().padEnd(4)} ${result.id.padEnd(16)} ${result.latencyMs} ms${failure ? ` — ${failure}` : ''}`);
    }
  } catch (error) { fatal = safeFailure(error); }
  finally {
    try { await cleanup(); } catch (error) { warnings.push(`Cleanup failed — ${safeFailure(error)}`); }
    resetRateLimitsForTests();
  }

  const categories = [...new Set(manifest.map(({ category }) => category))];
  const summary = categories.map((category) => {
    const rows = results.filter((result) => result.category === category);
    return { category, passed: rows.filter((row) => row.status === 'pass').length,
      failed: rows.filter((row) => row.status === 'fail').length, selected: selected.filter((intent) => intent.category === category).length,
      latencyMs: rows.reduce((sum, row) => sum + row.latencyMs, 0) };
  });
  const report = { runId, mode, target: remote ?? 'in-process', startedAt, finishedAt: new Date().toISOString(),
    selected: selected.length, passed: results.filter((row) => row.status === 'pass').length,
    failed: results.filter((row) => row.status === 'fail').length, unexecuted: selected.length - results.length,
    cleanup: { verified: cleanupVerified, trackedUsers: userIds.size, remainingRows: cleanupVerified ? 0 : null },
    catalogueWrites: 0, remoteOfflineChat: remote && mode === 'offline' ? 'Executed locally against the configured target DB with hosted keys cleared' : undefined,
    fatal, warnings, summary, results };
  const escape = (value: string) => value.replaceAll('|', '\\|').replaceAll('\n', ' ');
  const markdown = [
    '# Twiggy intent evaluation', '',
    `${report.passed}/${selected.length} passed. Mode ${mode}. Run ${runId}.`, '',
    `Cleanup ${cleanupVerified ? 'verified with zero remaining rows' : 'requires attention'}. Synthetic users tracked ${userIds.size}.`, '',
    ...(report.remoteOfflineChat ? [report.remoteOfflineChat, ''] : []),
    '| Category | Passed | Failed | Selected | Latency ms |', '| --- | ---: | ---: | ---: | ---: |',
    ...summary.map((row) => `| ${row.category} | ${row.passed} | ${row.failed} | ${row.selected} | ${row.latencyMs} |`), '',
    '| Intent | Result | Latency ms | Provider | Fallback reason | Evidence / failure |', '| --- | --- | ---: | --- | --- | --- |',
    ...results.map((row) => `| ${row.id} | ${row.status} | ${row.latencyMs} | ${row.providers.join(', ') || 'N/A'} | ${escape(row.fallbackReasons.join(', '))} | ${escape([row.layer, ...row.evidence, row.failure].filter(Boolean).join(' · '))} |`), '',
    ...(fatal ? [`Run aborted — ${fatal}`, ''] : []), ...warnings.map((warning) => `Warning — ${warning}`), '',
  ].join('\n');
  await mkdir('reports', { recursive: true });
  await writeFile('reports/eval-results.json', JSON.stringify(report, null, 2) + '\n');
  await writeFile('reports/eval-scorecard.md', markdown.trimEnd() + '\n');
  console.table(summary);
  console.log(`${report.passed}/${selected.length} passed; cleanup ${cleanupVerified ? 'verified' : 'unverified'}`);
  if (fatal) console.error(fatal);
  for (const warning of warnings) console.error(warning);
  if (report.failed || report.unexecuted || fatal || !cleanupVerified) process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error(safeFailure(error));
  process.exitCode = 1;
});
