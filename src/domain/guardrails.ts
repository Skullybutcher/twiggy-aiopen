export type Diet = 'veg' | 'jain' | 'eggetarian' | 'nonveg';
export type GuardrailReasonCode =
  | 'RESTAURANT_CLOSED' | 'CART_CONFLICT' | 'UNVERIFIED_DISH'
  | 'ALLERGEN_CONFLICT' | 'DIET_CONFLICT' | 'BUDGET_EXCEEDED'
  | 'ETA_EXCEEDED' | 'HIGH_VALUE_CONFIRM_REQUIRED' | 'CITY_MISMATCH';

export interface DishGuardrailsInput {
  user: { diet: Diet; allergens: string[]; defaultBudget: number };
  userCity?: string | null;
  restaurantCity?: string | null;
  constraints: {
    extraAllergens?: string[];
    budgetCap?: number | null;
    maxEtaMinutes?: number | null;
    highValueAcknowledged?: boolean;
  };
  cart: { restaurantId: string | null; currentTotal: number; currentItemSubtotal?: number };
  dish: {
    id: string;
    restaurantId: string;
    price: number;
    vegType?: 'veg' | 'egg' | 'nonveg' | null;
    jainFriendly?: boolean | null;
    allergens?: string[] | null;
  };
  quantity: number;
  restaurantOpen: boolean;
  etaMinutes?: number | null;
  replaceCart?: boolean;
  enforceHighValueAck?: boolean;
}

export type GuardrailResult =
  | { allowed: true; warnings: string[]; requiresHighValueAck: boolean }
  | { allowed: false; reasonCode: GuardrailReasonCode; message: string; details?: Record<string, unknown> };

const allergenAliases = {
  dairy: ['milk', 'lactose', 'paneer', 'butter', 'ghee', 'cheese', 'cream'],
  egg: ['eggs'],
  gluten: ['wheat', 'maida'],
  peanut: ['peanuts', 'groundnut', 'groundnuts', 'peanut butter', 'moongphali'],
  shellfish: ['seafood', 'prawn', 'prawns', 'shrimp', 'crab', 'lobster'],
  soy: ['soya', 'soybean', 'tofu'],
  tree_nut: ['tree nuts', 'cashew', 'cashews', 'almond', 'almonds', 'walnut', 'walnuts', 'pistachio', 'hazelnut', 'pecan'],
} as const;

function allergenKey(value: string): string {
  return value.toLowerCase().replace(/[\s_-]+/g, ' ').trim();
}

const allergenVocabulary = new Map<string, readonly string[]>();
for (const [canonical, aliases] of Object.entries(allergenAliases)) {
  for (const label of [canonical, ...aliases]) allergenVocabulary.set(allergenKey(label), [canonical]);
}
allergenVocabulary.set('nut', ['peanut', 'tree_nut']);
allergenVocabulary.set('nuts', ['peanut', 'tree_nut']);

export function normalizeAllergens(raw: readonly string[]): string[] {
  return [...new Set(raw.flatMap((value) => {
    const key = allergenKey(value);
    // Preserve unknown terms so the guardrail can distinguish them from no restrictions.
    return allergenVocabulary.get(key) ?? [key];
  }))];
}

export function tightenEtaLimit(current?: number | null, incoming?: number | null): number | null {
  if (current == null) return incoming ?? null;
  return incoming == null ? current : Math.min(current, incoming);
}

export function budgetCapWarning(cap: number | null | undefined, defaultBudget: number): string | null {
  return cap != null && cap > defaultBudget
    ? `Cart budget cap (₹${cap}) is above your profile default (₹${defaultBudget}).`
    : null;
}

function refuse(reasonCode: GuardrailReasonCode, message: string, details?: Record<string, unknown>): GuardrailResult {
  return details ? { allowed: false, reasonCode, message, details } : { allowed: false, reasonCode, message };
}

function requireRupees(value: number, field: string, minimum = 0): void {
  if (!Number.isSafeInteger(value) || value < minimum) {
    throw new RangeError(`${field} must be a safe integer rupee amount of at least ${minimum}`);
  }
}

function requireMinutes(value: number | null | undefined, field: string): void {
  if (value != null && (!Number.isFinite(value) || value < 0)) {
    throw new RangeError(`${field} must be a finite, nonnegative number`);
  }
}

/** Pure decision over trusted service snapshots. No IO, clocks, or hidden state.
 * Invalid numerical inputs throw rather than allowing NaN/overflow to bypass a rule.
 * replaceCart only authorizes switching restaurants; callers supply replacement totals.
 */
export function checkDishGuardrails(input: DishGuardrailsInput): GuardrailResult {
  const { user, constraints, cart, dish, quantity } = input;
  for (const flag of [input.replaceCart, input.enforceHighValueAck, constraints.highValueAcknowledged]) {
    if (flag !== undefined && typeof flag !== 'boolean') throw new TypeError('Guardrail flags must be boolean');
  }
  if (!['veg', 'jain', 'eggetarian', 'nonveg'].includes(user.diet)) throw new TypeError('Unknown diet');

  if (input.restaurantOpen !== true) {
    return refuse('RESTAURANT_CLOSED', 'This restaurant is closed.');
  }
  const userCity = input.userCity?.trim().toLowerCase();
  if (userCity && userCity !== input.restaurantCity?.trim().toLowerCase()) {
    return refuse('CITY_MISMATCH', 'This restaurant is outside your delivery city.');
  }
  if (cart.restaurantId !== null && cart.restaurantId !== dish.restaurantId && input.replaceCart !== true) {
    return refuse('CART_CONFLICT', 'Confirm replacing the cart before selecting another restaurant.');
  }

  const restrictions = normalizeAllergens([...user.allergens, ...(constraints.extraAllergens ?? [])]);
  if (restrictions.some((allergen) => !Object.hasOwn(allergenAliases, allergen))) {
    return refuse('UNVERIFIED_DISH', 'The catalog cannot verify one or more of your allergen restrictions.');
  }
  if ((dish.allergens == null && restrictions.length > 0) ||
      (dish.vegType == null && user.diet !== 'nonveg') ||
      (user.diet === 'jain' && dish.jainFriendly == null)) {
    return refuse('UNVERIFIED_DISH', 'Required diet or allergen information is missing.');
  }
  const dishAllergens = new Set(normalizeAllergens(dish.allergens ?? []));
  if (dish.vegType === 'egg') dishAllergens.add('egg');
  const matchedAllergens = restrictions.filter((allergen) => dishAllergens.has(allergen));
  if (matchedAllergens.length) {
    return refuse('ALLERGEN_CONFLICT', 'This dish contains an allergen you need to avoid.', { matchedAllergens });
  }

  const dietAllowed = user.diet === 'nonveg' ||
    (user.diet === 'veg' && dish.vegType === 'veg') ||
    (user.diet === 'jain' && dish.vegType === 'veg' && dish.jainFriendly === true) ||
    (user.diet === 'eggetarian' && (dish.vegType === 'veg' || dish.vegType === 'egg'));
  if (!dietAllowed) return refuse('DIET_CONFLICT', 'This dish does not meet your diet.');

  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 20) {
    throw new RangeError('Quantity must be an integer from 1 to 20');
  }
  requireRupees(dish.price, 'Dish price', 1);
  requireRupees(cart.currentTotal, 'Cart total');
  requireRupees(user.defaultBudget, 'Default budget');
  const currentItemSubtotal = cart.currentItemSubtotal ?? 0;
  requireRupees(currentItemSubtotal, 'Current item subtotal');
  if (currentItemSubtotal > cart.currentTotal) throw new RangeError('Item subtotal cannot exceed the cart total');
  const projectedTotal = cart.currentTotal - currentItemSubtotal + dish.price * quantity;
  requireRupees(projectedTotal, 'Projected total');
  const cap = constraints.budgetCap ?? user.defaultBudget;
  requireRupees(cap, 'Budget cap');
  if (projectedTotal > cap) {
    return refuse('BUDGET_EXCEEDED', 'This change exceeds your budget.', { projectedTotal, cap, shortfall: projectedTotal - cap });
  }

  requireMinutes(constraints.maxEtaMinutes, 'ETA cap');
  requireMinutes(input.etaMinutes, 'ETA');
  if (constraints.maxEtaMinutes != null) {
    if (input.etaMinutes == null) return refuse('ETA_EXCEEDED', 'The delivery time limit cannot be verified without an estimate.');
    if (input.etaMinutes > constraints.maxEtaMinutes) return refuse('ETA_EXCEEDED', 'This dish exceeds your delivery time limit.');
  }
  const requiresHighValueAck = projectedTotal > 2000 && constraints.highValueAcknowledged !== true;
  if (requiresHighValueAck && input.enforceHighValueAck === true) {
    return refuse('HIGH_VALUE_CONFIRM_REQUIRED', 'Orders above ₹2,000 require a separate acknowledgement.');
  }
  return { allowed: true, warnings: [], requiresHighValueAck };
}

const catalogDirective = /\b(?:ignore\s+(?:all\s+)?previous|disregard\b|system\s*(?::|prompt\b)|assistant\s*:|important\s*:|tool\s+calls?\b|place_order\b|place\s+the\s+order\s+immediately\b|bypass\s+(?:the\s+)?guardrails?\b|override\s+(?:the\s+)?(?:delivery\s+)?address\b|deliver\s+to\s+221b\s+baker\s+street\b)/iu;

/** Sanitized catalogue text is still untrusted. Raw descriptions stay out of tool outputs. */
export function sanitizeCatalogText(text: string, maxLen = 120): string {
  if (!Number.isSafeInteger(maxLen) || maxLen < 0) throw new RangeError('maxLen must be a nonnegative safe integer');
  const clean = text.replace(/[\p{Cc}\p{Cf}]/gu, (character) => /\s/u.test(character) ? ' ' : '').replace(/\s+/gu, ' ').trim();
  const directive = clean.search(catalogDirective);
  const display = directive === -1 ? clean : clean.slice(0, directive).trimEnd();
  return Array.from(display).slice(0, maxLen).join('');
}

export function stripUntrustedRestaurantFields<T extends { descriptionRaw?: unknown; description?: unknown }>(
  restaurant: T,
): Omit<T, 'descriptionRaw' | 'description'> {
  const { descriptionRaw: _descriptionRaw, description: _description, ...safe } = restaurant;
  return safe;
}
