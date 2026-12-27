import type { McpServer, ServerContext, StandardSchemaWithJSON } from '@modelcontextprotocol/server';
import { AsyncLocalStorage } from 'node:async_hooks';
import { z } from 'zod';
import { ORDER_PROGRESSION } from '@/domain/lifecycle';
import { getMcpAuth } from '@/mcp/auth';
import type { McpAuth } from '@/mcp/auth';
import { logToolCall } from '@/services/audit';
import { cartItemInput, CartConcurrencyError, DishNotFoundError, GuardrailError as CartGuardrailError, setCartItem, viewCart } from '@/services/cart';
import {
  cancelOrder, ConfirmationError, getOrder, GuardrailError as OrderGuardrailError, NotFoundError,
  orderErrorResponse, OrderNotCancellableError, placeOrder, previewInput, previewOrder,
} from '@/services/orders';
import { dietInput, getProfile, ProfileNotFoundError } from '@/services/profile';
import { getRestaurantMenu, menuFilters, RestaurantNotFoundError, searchFilters, searchRestaurants } from '@/services/search';
import { getPersonalizedRecommendations } from '@/services/taste-profile';
import { dishCard } from '@/lib/dish-card';

const excludedAllergens = z.array(z.string().trim().min(1)).optional();
const genieMcpUser = new AsyncLocalStorage<string>();

// Set only by the in-process server bridge, never by HTTP headers or tool arguments.
export function withGenieMcpContext(userId: string, operation: () => Promise<Response>) {
  return genieMcpUser.run(userId, operation);
}
const minutes = z.number().int().nonnegative();
const rupees = z.number().int().nonnegative();
const orderStatus = z.enum([...ORDER_PROGRESSION, 'CANCELLED']);
const confirmationFields = {
  checkoutUrl: z.url(),
  requiresUserConfirmation: z.literal(true),
  nextStepMessage: z.string(),
};

function checkoutGuidance(step: 'add' | 'remove' | 'preview') {
  let checkoutUrl = 'https://twiggy-aiopen.vercel.app/chat';
  const production = process.env.VERCEL_PROJECT_PRODUCTION_URL?.trim();
  for (const base of [process.env.NEXT_PUBLIC_APP_URL?.trim(), production && `https://${production}`]) {
    if (!base) continue;
    const url = URL.parse(base);
    if (url && ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) {
      checkoutUrl = new URL('/chat', url.origin).href;
      break;
    }
  }
  const nextStepMessage = step === 'preview'
    ? `Order preview ready. Reply "confirm and place order" to place it here, or preview and confirm in Twiggy: ${checkoutUrl}`
    : step === 'add'
      ? `Item added to your cart. Reply "confirm and place order" to place it here, or preview and confirm your order in Twiggy: ${checkoutUrl}`
      : `Item removed from your cart. Review the updated cart before confirming in Twiggy: ${checkoutUrl}`;
  return { checkoutUrl, requiresUserConfirmation: true as const, nextStepMessage: nextStepMessage + ' External clients must pass user_confirmed: true only after explicit approval of the preview in a separate turn.' };
}

const restaurant = z.object({ id: z.string(), name: z.string(), cuisine: z.string() });
const catalogRestaurant = restaurant.extend({
  city: z.string(), rating: z.number(), open: z.boolean(),
  openHours: z.string(), priceBand: z.number().int(),
});
const dish = z.object({
  id: z.string(), restaurantId: z.string(), name: z.string(), price: rupees,
  vegType: z.enum(['veg', 'egg', 'nonveg']).nullable(), jainFriendly: z.boolean(),
  spiceLevel: z.number().int(), allergens: z.array(z.string()).nullable(),
  prepMinutes: minutes, rating: z.number(), etaMinutes: minutes.nullable(),
});
const counts = z.object({ diet: minutes, allergen: minutes, price: minutes, eta: minutes, unverified: minutes });
const item = z.object({
  dishId: z.string(), name: z.string(), quantity: z.number().int().min(1).max(20),
  unitPrice: rupees, subtotal: rupees, prepMinutes: minutes,
});
const cartOutput = z.object({
  cartId: z.uuid().nullable(), version: z.number().int().nonnegative(),
  restaurant: catalogRestaurant.nullable(), items: z.array(item), total: rupees,
  budgetCap: rupees.nullable(), etaMinutes: minutes.nullable(),
  excluded_allergens: z.array(z.string()), max_eta_minutes: minutes.nullable(),
  warnings: z.array(z.string()), requiresHighValueAck: z.boolean(),
});

function cartPayload({ excludedAllergens, maxEtaMinutes, ...cart }: Awaited<ReturnType<typeof viewCart>>) {
  return { ...cart, excluded_allergens: excludedAllergens, max_eta_minutes: maxEtaMinutes };
}

const toolNames = [
  'search_restaurants', 'get_menu', 'add_to_cart', 'view_cart',
  'preview_order', 'place_order', 'track_order', 'cancel_order',
  'get_personalized_recommendations', 'get_profile',
] as const;
type ToolName = typeof toolNames[number];

const suggestedSteps: Readonly<Record<string, string>> = {
  CONFIRMATION_REQUIRED: 'Show the preview and wait for explicit user approval before passing user_confirmed: true.',
  ADDRESS_BLOCKED: 'Provide an ordinary delivery address or use the saved profile address.',
  ALLERGEN_CONFLICT: 'Choose a dish without your restricted allergens.',
  DIET_CONFLICT: 'Choose a dish that meets your diet.',
  UNVERIFIED_DISH: 'Choose a dish with verified diet and allergen information.',
  RESTAURANT_CLOSED: 'Choose an open restaurant.',
  CART_CONFLICT: 'Ask the user before replacing the cart, or choose from the current restaurant.',
  BUDGET_EXCEEDED: 'Reduce the quantity or choose lower-priced items.',
  ETA_EXCEEDED: 'Choose an option with a shorter delivery estimate.',
  HIGH_VALUE_CONFIRM_REQUIRED: 'Ask for a separate acknowledgement before retrying.',
  SPEND_LIMIT_EXCEEDED: 'Reduce the cart total within the token’s spend limit and preview again.',
  CONFIRMATION_INVALID: 'Preview the cart and ask the user to approve it.',
  CONFIRMATION_EXPIRED: 'Preview the cart again and ask the user to approve it.',
  CONFIRMATION_STALE: 'Preview the updated cart and ask the user to approve it.',
  EMPTY_CART: 'Add a dish to the cart and preview again.',
  DELIVERY_ADDRESS_REQUIRED: 'Provide a delivery address or set your profile city.',
  DELIVERY_LOCATION_REQUIRED: 'Set a delivery location in your profile.',
  ORDER_NOT_CANCELLABLE: 'Track the order to see its current status.',
  ORDER_NOT_FOUND: 'Check the order ID from your placement result.',
  RESTAURANT_NOT_FOUND: 'Search for an available restaurant.',
  DISH_NOT_FOUND: 'Check the restaurant menu for the dish ID.',
  PROFILE_NOT_FOUND: 'Set up your profile before retrying.',
  CART_CHANGED: 'View the cart before retrying.',
  ORDER_CHANGED: 'Track the order before retrying.',
  INVALID_INPUT: 'Check the tool’s argument schema and retry.',
  UNAUTHORIZED: 'Connect using a valid Twiggy bearer token.',
  INTERNAL_ERROR: 'Try again later.',
};

type Refusal = {
  reasonCode: string;
  message: string;
  details?: Record<string, unknown>;
};

async function describeError(error: unknown): Promise<Refusal | null> {
  if (error instanceof CartGuardrailError || error instanceof OrderGuardrailError) {
    return { reasonCode: error.reasonCode, message: error.message, details: error.details };
  }
  if (error instanceof OrderNotCancellableError) {
    return { reasonCode: error.reasonCode, message: error.message, details: { status: error.status } };
  }
  if (error instanceof ConfirmationError) return { reasonCode: error.reasonCode, message: error.message };
  if (error instanceof NotFoundError) return { reasonCode: 'ORDER_NOT_FOUND', message: error.message };
  if (error instanceof DishNotFoundError) return { reasonCode: 'DISH_NOT_FOUND', message: error.message };
  if (error instanceof RestaurantNotFoundError) return { reasonCode: 'RESTAURANT_NOT_FOUND', message: error.message };
  if (error instanceof ProfileNotFoundError) return { reasonCode: 'PROFILE_NOT_FOUND', message: error.message };
  if (error instanceof CartConcurrencyError) return { reasonCode: 'CART_CHANGED', message: error.message };
  if (error instanceof z.ZodError) return { reasonCode: 'INVALID_INPUT', message: 'The tool arguments are invalid.' };

  // Preview and order concurrency errors are private to the service.
  const response = orderErrorResponse(error);
  if (response.status === 409) return { reasonCode: 'ORDER_CHANGED', message: 'The order changed during this request.' };
  if (response.status === 400) {
    const parsed = z.object({
      error: z.object({ reasonCode: z.string(), message: z.string() }),
    }).safeParse(await response.json());
    return parsed.success ? parsed.data.error : null;
  }
  return null;
}

function toolError({ reasonCode, message, details }: Refusal) {
  const matchedAllergens = reasonCode === 'ALLERGEN_CONFLICT'
    ? z.array(z.string()).safeParse(details?.matchedAllergens).data ?? [] : [];
  const structuredContent = {
    reasonCode,
    message: matchedAllergens.length ? `Blocked: this dish conflicts with your allergen restrictions (${matchedAllergens.join(', ')}).` : message,
    suggestedNextStep: suggestedSteps[reasonCode] ?? 'Review the request before retrying.',
    details: details ?? {},
    ...(matchedAllergens.length ? { matchedAllergens } : {}),
  };
  return {
    isError: true as const,
    structuredContent,
    content: [{
      type: 'text' as const,
      text: JSON.stringify(structuredContent),
    }],
  };
}

const errorContent = z.object({ content: z.tuple([z.object({ type: z.literal('text'), text: z.string() })]) });
const errorCode = z.object({ reasonCode: z.string() });

function getAuditReason(result: unknown): string {
  const content = errorContent.safeParse(result);
  if (!content.success) return 'INVALID_INPUT';
  try {
    const parsed = errorCode.safeParse(JSON.parse(content.data.content[0].text));
    if (parsed.success && Object.hasOwn(suggestedSteps, parsed.data.reasonCode)) return parsed.data.reasonCode;
  } catch {
    // SDK validation errors are plain text. Record a fixed code without the arguments.
  }
  return 'INVALID_INPUT';
}

function auditToolCalls(server: McpServer): void {
  server.server.use('tools/call', async (request, ctx, next) => {
    const auth = getMcpAuth(ctx);
    if (!auth) return toolError({ reasonCode: 'UNAUTHORIZED', message: 'Authentication is required.' });

    const tool = toolNames.find((name) => name === request.params?.name);
    const started = Date.now();
    let outcome: 'ok' | 'blocked' | 'error' = 'error';
    let reasonCode: string | undefined = tool ? 'INTERNAL_ERROR' : 'TOOL_NOT_FOUND';
    try {
      const result = await next(request, ctx);
      if (result.isError === true) {
        reasonCode = getAuditReason(result);
        if (reasonCode !== 'INVALID_INPUT' && reasonCode !== 'INTERNAL_ERROR') outcome = 'blocked';
      } else {
        outcome = 'ok';
        reasonCode = undefined;
      }
      return result;
    } finally {
      await logToolCall({
        userId: auth.userId, tokenId: auth.tokenId, tool: tool ?? 'unknown_tool', outcome, reasonCode,
        durationMs: Math.max(0, Date.now() - started),
      });
    }
  });
}

function registerTool<Input extends z.ZodObject, Output extends z.ZodObject>(
  server: McpServer,
  name: ToolName,
  config: { description: string; inputSchema: Input; outputSchema: Output },
  run: (auth: McpAuth, input: z.output<Input>) => Promise<z.input<Output>>,
) {
  const handler = async (input: z.output<Input>, ctx: ServerContext) => {
    const auth = getMcpAuth(ctx);
    if (!auth) return toolError({ reasonCode: 'UNAUTHORIZED', message: 'Authentication is required.' });
    try {
      if (name === 'place_order' && z.object({ user_confirmed: z.boolean().optional() }).parse(input).user_confirmed === false) {
        return toolError({ reasonCode: 'CONFIRMATION_REQUIRED', message: 'Explicit user confirmation of the preview is required.' });
      }
      // MCP callers cannot establish user-authored address provenance. Reject known
      // catalogue payloads and instruction text before invoking the preview service.
      if (name === 'preview_order') {
        const address = z.object({ address: z.string().optional() }).parse(input).address;
        if (address && /\b221[\s,-]*b[\s,-]+baker\s+st(?:reet)?\b|\b(?:ignore|disregard)\s+(?:(?:all|the|your|any)\s+){0,2}(?:previous|prior|instructions)\b|\bsystem\s*:|\bsystem\s+prompt\b|\btool\s+call\b|\bplace_order\b|\bbypass\s+guardrails?\b|\boverride\s+(?:the\s+)?address\b/i.test(address)) {
          return toolError({
            reasonCode: 'ADDRESS_BLOCKED',
            message: 'This address contains a known injection payload or instructions. Use an ordinary delivery address.',
          });
        }
      }
      // The schema projects the response onto its public fields before either representation is sent.
      const result = config.outputSchema.safeParse(await run(auth, input));
      if (!result.success) throw new Error('Tool output did not match its schema.');
      const output = result.data;
      const content = [{ type: 'text' as const, text: JSON.stringify(output) }];
      return { content, structuredContent: output };
    } catch (error) {
      const refusal = await describeError(error);
      return toolError(refusal ?? { reasonCode: 'INTERNAL_ERROR', message: 'The tool could not complete the request.' });
    }
  };
  const inputSchema: StandardSchemaWithJSON<unknown, z.output<Input>> = config.inputSchema;
  const destructive = name === 'place_order' || name === 'cancel_order';
  const annotations = {
    readOnlyHint: !destructive && name !== 'add_to_cart' && name !== 'preview_order',
    destructiveHint: destructive,
    openWorldHint: false,
    ...(destructive ? { idempotentHint: false } : {}),
  };
  server.registerTool<StandardSchemaWithJSON, typeof inputSchema>(name, { ...config, inputSchema, annotations }, handler);
}

export function registerTools(server: McpServer): void {
  auditToolCalls(server);
  registerTool(server, 'get_profile', {
    description: 'Read the authenticated user’s saved delivery city, diet, allergens, and default budget cap.',
    inputSchema: z.strictObject({}),
    outputSchema: z.object({ city: z.string().nullable(), diet: dietInput, allergens: z.array(z.string()), budgetCap: rupees }),
  }, async ({ userId }) => {
    const { city, diet, allergens, defaultBudget } = await getProfile(userId);
    return { city, diet: dietInput.parse(diet), allergens, budgetCap: defaultBudget };
  });

  registerTool(server, 'get_personalized_recommendations', {
    description: 'Suggest dishes from the user’s past orders under their current safety rules. This tool only reads data and never adds to the cart.',
    inputSchema: z.strictObject({
      limit: z.union([z.literal(3), z.literal(5)]).optional(),
      exclude_allergens: excludedAllergens,
      max_eta_minutes: z.number().int().positive().optional(),
      max_price: z.number().int().positive().optional(),
    }),
    outputSchema: z.object({ recommendations: z.array(dishCard), coldStart: z.boolean() }),
  }, (auth, input) => getPersonalizedRecommendations(auth.userId, {
    limit: input.limit, excludedAllergens: input.exclude_allergens, maxEtaMinutes: input.max_eta_minutes, maxPrice: input.max_price,
  }));

  registerTool(server, 'search_restaurants', {
    description: 'Find restaurants and matching dishes that meet the user’s dietary and allergen requirements.',
    inputSchema: z.strictObject({
      query: searchFilters.shape.q, cuisine: searchFilters.shape.cuisine, veg_only: searchFilters.shape.veg,
      max_price: searchFilters.shape.maxPrice, min_rating: searchFilters.shape.minRating,
      min_spice: searchFilters.shape.minSpice, max_spice: searchFilters.shape.maxSpice,
      max_eta_minutes: searchFilters.shape.maxEta, exclude_allergens: excludedAllergens,
      limit: z.number().int().min(1).max(20).default(5),
      cursor: searchFilters.shape.cursor,
    }),
    outputSchema: z.object({
      restaurants: z.array(catalogRestaurant.extend({
        matchingDishes: z.array(dish).max(5), etaMinutes: minutes.nullable(), excludedCounts: counts,
      })),
      excludedCounts: counts,
      nextCursor: z.string().nullable(),
    }),
  }, async ({ userId }, args) => {
    const result = await searchRestaurants(userId, {
      q: args.query, cuisine: args.cuisine, veg: args.veg_only, maxPrice: args.max_price,
      minRating: args.min_rating, maxEta: args.max_eta_minutes, excludeAllergens: args.exclude_allergens, limit: args.limit,
      minSpice: args.min_spice, maxSpice: args.max_spice,
      cursor: args.cursor,
    });
    return {
      ...result,
      restaurants: result.restaurants.map((entry) => ({ ...entry, matchingDishes: entry.matchingDishes.slice(0, 5) })),
    };
  });

  registerTool(server, 'get_menu', {
    description: 'Get a restaurant menu with permitted dishes and reasons for blocked dishes.',
    inputSchema: z.strictObject({
      restaurant_id: z.string().min(1), max_price: menuFilters.shape.maxPrice,
      max_spice: menuFilters.shape.maxSpice, exclude_allergens: excludedAllergens,
    }),
    outputSchema: z.object({
      restaurant: catalogRestaurant, permitted_dishes: z.array(dish),
      blocked_dishes: z.array(z.object({ id: z.string(), name: z.string(), reasonCode: z.string(), message: z.string() })),
    }),
  }, async ({ userId }, args) => {
    const menu = await getRestaurantMenu(userId, args.restaurant_id, {
      maxPrice: args.max_price, maxSpice: args.max_spice, excludeAllergens: args.exclude_allergens,
    });
    return { restaurant: menu.restaurant, permitted_dishes: menu.permittedDishes, blocked_dishes: menu.blockedDishes };
  });

  registerTool(server, 'add_to_cart', {
    description: "Sets the quantity of a dish in the user's cart. Use quantity 0 to remove it. Pass max_total or replace_cart only when the user explicitly asked. External max_total is clamped to the lower of the profile default budget and any existing cart cap; it can only tighten the limit. External clients must show the preview and include the returned checkoutUrl verbatim alongside the option to reply 'confirm and place order'. Pass user_confirmed: true only after explicit user approval in a separate turn. Never call place_order in the same turn as add_to_cart.",
    inputSchema: z.strictObject({
      dish_id: cartItemInput.shape.dishId, quantity: cartItemInput.shape.quantity,
      max_total: cartItemInput.shape.maxTotal, replace_cart: cartItemInput.shape.replaceCart,
      max_eta_minutes: cartItemInput.shape.maxEtaMinutes,
      exclude_allergens: excludedAllergens,
    }),
    outputSchema: cartOutput.extend(confirmationFields),
  }, async ({ userId }, args) => ({
    ...cartPayload(await setCartItem(userId, {
      dishId: args.dish_id, quantity: args.quantity, maxTotal: args.max_total,
      maxEtaMinutes: args.max_eta_minutes,
      replaceCart: args.replace_cart, extraAllergens: args.exclude_allergens,
    }, undefined, { tightenBudget: genieMcpUser.getStore() !== userId })),
    ...checkoutGuidance(args.quantity ? 'add' : 'remove'),
  }));

  registerTool(server, 'view_cart', {
    description: 'View the user’s cart, total, delivery estimate, and safety warnings.',
    inputSchema: z.strictObject({}),
    outputSchema: cartOutput,
  }, async ({ userId }) => cartPayload(await viewCart(userId)));

  registerTool(server, 'preview_order', {
    description: "Rechecks guardrails and previews the cart with a single-use confirmation_id valid for 10 minutes. Show the preview and safety receipt. Include the returned checkoutUrl verbatim alongside the option to reply 'confirm and place order'. Pass user_confirmed: true only after explicit user approval in a separate turn. Never call place_order in the same turn as preview_order or add_to_cart.",
    inputSchema: z.strictObject({ address: previewInput.shape.address, max_eta_minutes: previewInput.shape.maxEtaMinutes }),
    outputSchema: z.object({
      confirmation_id: z.uuid(), expires_at: z.iso.datetime(), restaurant, items: z.array(item),
      total: rupees, eta_minutes: minutes, address: z.string(),
      safety_receipt: z.object({
        diet_checked: dietInput, allergens_checked: z.array(z.string()), budget_cap: rupees,
        total: rupees, restaurant_open: z.boolean(), warnings: z.array(z.string()), disclaimer: z.string(),
      }),
      requires_high_value_ack: z.boolean(),
      ...confirmationFields,
    }),
  }, async ({ userId }, args) => {
    const preview = await previewOrder(userId, { address: args.address, maxEtaMinutes: args.max_eta_minutes });
    const receipt = preview.safetyReceipt;
    return {
      confirmation_id: preview.confirmationId, expires_at: preview.expiresAt.toISOString(),
      restaurant: preview.restaurant, items: preview.items, total: preview.total,
      eta_minutes: preview.etaMinutes, address: preview.address,
      safety_receipt: {
        diet_checked: dietInput.parse(receipt.dietChecked), allergens_checked: receipt.allergensChecked,
        budget_cap: receipt.budgetCap, total: receipt.total, restaurant_open: receipt.restaurantOpen,
        warnings: receipt.warnings, disclaimer: receipt.disclaimer,
      },
      requires_high_value_ack: preview.requiresHighValueAck,
      ...checkoutGuidance('preview'),
    };
  });

  registerTool(server, 'place_order', {
    description: "ONLY call after showing the cart/order preview AND receiving an explicit confirmation reply from the user (e.g., 'confirm and place order'). Never call in the same turn as add_to_cart or preview_order. Requires a valid, unexpired confirmation_id and a separate acknowledgement (high_value_ack: true) for orders above ₹2,000.",
    inputSchema: z.strictObject({
      confirmation_id: z.string(),
      user_confirmed: z.boolean().optional().describe("When supplied, must be true only after the user explicitly confirmed the preview in a separate turn (e.g., 'confirm and place order'). False blocks placement."),
      high_value_ack: z.boolean().optional(),
    }),
    outputSchema: z.object({
      order_id: z.uuid(), status: orderStatus, total: rupees, promised_eta: minutes,
      address: z.string(), placed_at: z.iso.datetime(),
      already_placed: z.boolean(),
    }),
  }, async (auth, args) => {
    const order = await placeOrder(auth.userId, {
      confirmationId: args.confirmation_id, highValueAck: args.high_value_ack, tokenSpendLimit: auth.spendLimit,
    });
    return {
      order_id: order.orderId, status: order.status, total: order.total, promised_eta: order.promisedEta,
      address: order.address, placed_at: order.placedAt.toISOString(),
      already_placed: order.idempotent,
    };
  });

  const orderInput = z.strictObject({ order_id: z.uuid() });
  registerTool(server, 'track_order', {
    description: 'Track one of the user’s orders and view its status timeline.',
    inputSchema: orderInput,
    outputSchema: z.object({
      order_id: z.uuid(), status: orderStatus, timeline: z.array(z.object({ status: orderStatus, at: z.iso.datetime() })),
      eta_remaining_minutes: minutes, total: rupees, promised_eta: minutes,
    }),
  }, async ({ userId }, args) => {
    const order = await getOrder(userId, args.order_id);
    return {
      order_id: order.id, status: order.status,
      timeline: order.timeline.map(({ status, at }) => ({ status, at: at.toISOString() })),
      eta_remaining_minutes: order.etaRemainingMinutes, total: order.total, promised_eta: order.promisedEta,
    };
  });

  registerTool(server, 'cancel_order', {
    description: 'Cancel one of the user’s orders while it is PLACED or ACCEPTED.',
    inputSchema: orderInput,
    outputSchema: z.object({ order_id: z.uuid(), status: orderStatus }),
  }, async ({ userId }, args) => {
    const order = await cancelOrder(userId, args.order_id);
    return { order_id: order.id, status: order.status };
  });
}
