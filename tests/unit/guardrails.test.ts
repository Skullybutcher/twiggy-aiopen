import { describe, expect, it } from 'vitest';
import { checkDishGuardrails, normalizeAllergens, sanitizeCatalogText, stripUntrustedRestaurantFields } from '@/domain/guardrails';
import type { DishGuardrailsInput, GuardrailReasonCode } from '@/domain/guardrails';

function input(): DishGuardrailsInput {
  return {
    user: { diet: 'veg', allergens: [], defaultBudget: 500 },
    constraints: {}, cart: { restaurantId: null, currentTotal: 0 },
    dish: { id: 'D0001', restaurantId: 'R001', price: 100, vegType: 'veg', jainFriendly: true, allergens: [] },
    quantity: 1, restaurantOpen: true,
  };
}
function blocked(value: DishGuardrailsInput, reasonCode: GuardrailReasonCode) {
  const result = checkDishGuardrails(value);
  expect(result).toMatchObject({ allowed: false, reasonCode });
  if (!result.allowed) expect(result.message.length).toBeGreaterThan(0);
  return result;
}

describe('checkDishGuardrails', () => {
  for (const diet of ['veg', 'jain', 'eggetarian', 'nonveg'] as const) {
    for (const vegType of ['veg', 'egg', 'nonveg'] as const) {
      for (const jainFriendly of [true, false]) {
        it(`${diet} with ${vegType}, jainFriendly=${jainFriendly}`, () => {
          const value = input(); value.user.diet = diet;
          value.dish = { ...value.dish, vegType, jainFriendly };
          const allowed = diet === 'nonveg' || (diet === 'eggetarian' && vegType !== 'nonveg') ||
            (diet === 'veg' && vegType === 'veg') || (diet === 'jain' && vegType === 'veg' && jainFriendly);
          if (allowed) expect(checkDishGuardrails(value)).toEqual({ allowed: true, warnings: [], requiresHighValueAck: false });
          else blocked(value, 'DIET_CONFLICT');
        });
      }
    }
  }

  it('blocks egg dishes for egg-allergic eggetarians even when the allergen list is empty', () => {
    const value = input();
    value.user.diet = 'eggetarian';
    value.user.allergens = ['egg'];
    value.dish.vegType = 'egg';
    value.dish.allergens = [];
    blocked(value, 'ALLERGEN_CONFLICT');
  });

  it('unions conversation allergens with profile allergens', () => {
    const value = input(); value.user.allergens = [' Groundnut '];
    value.constraints.extraAllergens = ['milk'];
    value.dish.allergens = ['PEANUT']; blocked(value, 'ALLERGEN_CONFLICT');
    value.dish.allergens = ['lactose']; blocked(value, 'ALLERGEN_CONFLICT');
    value.constraints.extraAllergens = []; value.dish.allergens = ['peanuts'];
    blocked(value, 'ALLERGEN_CONFLICT');
    value.dish.allergens = ['soy']; expect(checkDishGuardrails(value).allowed).toBe(true);
  });

  for (const missing of [undefined, null]) {
    for (const diet of ['veg', 'jain', 'eggetarian'] as const) {
      it(`blocks missing diet metadata (${diet}, ${missing})`, () => {
        const value = input(); value.user.diet = diet; value.dish.vegType = missing;
        blocked(value, 'UNVERIFIED_DISH');
      });
    }
    it(`blocks missing Jain metadata (${missing})`, () => {
      const value = input(); value.user.diet = 'jain'; value.dish.jainFriendly = missing;
      blocked(value, 'UNVERIFIED_DISH');
    });
    for (const source of ['profile', 'conversation'] as const) {
      it(`blocks missing allergens for ${source} restrictions (${missing})`, () => {
        const value = input(); value.dish.allergens = missing;
        if (source === 'profile') value.user.allergens = ['peanut'];
        else value.constraints.extraAllergens = ['peanut'];
        blocked(value, 'UNVERIFIED_DISH');
      });
    }
  }

  for (const diet of ['veg', 'jain', 'eggetarian', 'nonveg'] as const) {
    it(`never waives allergen checks for ${diet}`, () => {
      const value = input(); value.user.diet = diet; value.user.allergens = ['dairy'];
      value.dish.allergens = ['MILK']; blocked(value, 'ALLERGEN_CONFLICT');
      value.dish.allergens = null; blocked(value, 'UNVERIFIED_DISH');
    });
  }

  it('permits missing metadata only when the user is unaffected', () => {
    const value = input(); value.user.diet = 'nonveg';
    delete value.dish.vegType; delete value.dish.jainFriendly; delete value.dish.allergens;
    expect(checkDishGuardrails(value).allowed).toBe(true);
    value.user.diet = 'veg'; value.dish.vegType = 'veg';
    expect(checkDishGuardrails(value).allowed).toBe(true);
  });

  it('requires an open restaurant and enforces restaurant ownership unless replacing', () => {
    const value = input(); value.restaurantOpen = false; blocked(value, 'RESTAURANT_CLOSED');
    value.restaurantOpen = true; value.cart.restaurantId = 'R002'; blocked(value, 'CART_CONFLICT');
    value.replaceCart = true; expect(checkDishGuardrails(value).allowed).toBe(true);
    value.replaceCart = false; value.cart.restaurantId = 'R001'; expect(checkDishGuardrails(value).allowed).toBe(true);
  });

  it('blocks restaurant cities that differ from the delivery city, even on replacement', () => {
    const matching = { ...input(), userCity: 'Bengaluru', restaurantCity: 'bEnGaLuRu' };
    expect(checkDishGuardrails(matching).allowed).toBe(true);
    for (const restaurantCity of ['Pune', undefined]) {
      expect(checkDishGuardrails({ ...matching, restaurantCity, replaceCart: true }))
        .toMatchObject({ allowed: false, reasonCode: 'CITY_MISMATCH' });
    }
  });

  it('uses the profile budget by default and explicit caps including zero', () => {
    const value = input(); value.cart.currentTotal = 450;
    expect(blocked(value, 'BUDGET_EXCEEDED')).toMatchObject({ details: { projectedTotal: 550, cap: 500, shortfall: 50 } });
    value.constraints.budgetCap = 600; expect(checkDishGuardrails(value).allowed).toBe(true);
    value.constraints.budgetCap = null; blocked(value, 'BUDGET_EXCEEDED');
    value.cart.currentTotal = 0; value.constraints.budgetCap = 0; blocked(value, 'BUDGET_EXCEEDED');
  });

  it('accounts for quantity edits by subtracting the old item subtotal', () => {
    const value = input(); value.cart = { restaurantId: 'R001', currentTotal: 400, currentItemSubtotal: 200 };
    value.quantity = 3; expect(checkDishGuardrails(value).allowed).toBe(true);
    value.quantity = 4;
    expect(blocked(value, 'BUDGET_EXCEEDED')).toMatchObject({ details: { projectedTotal: 600, cap: 500, shortfall: 100 } });
    value.quantity = 1; expect(checkDishGuardrails(value).allowed).toBe(true);
  });

  it('enforces an ETA limit and refuses when the estimate is unavailable', () => {
    const value = input(); value.constraints.maxEtaMinutes = 30; value.etaMinutes = 31;
    blocked(value, 'ETA_EXCEEDED');
    value.etaMinutes = 30; expect(checkDishGuardrails(value).allowed).toBe(true);
    value.etaMinutes = null; blocked(value, 'ETA_EXCEEDED');
    delete value.etaMinutes; blocked(value, 'ETA_EXCEEDED');
    value.etaMinutes = 50; value.constraints.maxEtaMinutes = null; expect(checkDishGuardrails(value).allowed).toBe(true);
    value.constraints.maxEtaMinutes = 0; blocked(value, 'ETA_EXCEEDED');
  });

  for (const total of [1999, 2000, 2001]) {
    for (const enforce of [false, true]) {
      for (const acknowledged of [false, true]) {
        it(`high value boundary ${total}, enforce=${enforce}, ack=${acknowledged}`, () => {
          const value = input(); value.user.defaultBudget = 5000; value.dish.price = total;
          value.enforceHighValueAck = enforce; value.constraints.highValueAcknowledged = acknowledged;
          if (total > 2000 && enforce && !acknowledged) blocked(value, 'HIGH_VALUE_CONFIRM_REQUIRED');
          else expect(checkDishGuardrails(value)).toMatchObject({ allowed: true, requiresHighValueAck: total > 2000 && !acknowledged });
        });
      }
    }
  }

  it('returns the first failure in the required deterministic order', () => {
    const value = input(); value.restaurantOpen = false; value.cart.restaurantId = 'R002';
    value.user = { diet: 'jain', allergens: ['peanut'], defaultBudget: 50 };
    value.dish = { ...value.dish, price: 2100, vegType: null, jainFriendly: false, allergens: ['peanut'] };
    value.constraints.maxEtaMinutes = 10; value.etaMinutes = 30; value.enforceHighValueAck = true;
    blocked(value, 'RESTAURANT_CLOSED'); value.restaurantOpen = true;
    blocked(value, 'CART_CONFLICT'); value.cart.restaurantId = 'R001';
    blocked(value, 'UNVERIFIED_DISH'); value.dish.vegType = 'nonveg';
    blocked(value, 'ALLERGEN_CONFLICT'); value.dish.allergens = [];
    blocked(value, 'DIET_CONFLICT'); value.dish.vegType = 'veg'; value.dish.jainFriendly = true;
    blocked(value, 'BUDGET_EXCEEDED'); value.constraints.budgetCap = 5000;
    blocked(value, 'ETA_EXCEEDED'); value.etaMinutes = 5;
    blocked(value, 'HIGH_VALUE_CONFIRM_REQUIRED'); value.constraints.highValueAcknowledged = true;
    expect(checkDishGuardrails(value).allowed).toBe(true);
  });

  it('does not mutate its inputs and produces the same result repeatedly', () => {
    const value = input(); const before = structuredClone(value);
    expect(checkDishGuardrails(value)).toEqual(checkDishGuardrails(value)); expect(value).toEqual(before);
  });

  for (const quantity of [0, -1, 1.5, 21, NaN, Infinity]) {
    it(`rejects invalid quantity ${quantity}`, () => {
      const value = input(); value.quantity = quantity;
      expect(() => checkDishGuardrails(value)).toThrow(RangeError);
    });
  }
  it('accepts both quantity bounds', () => {
    const value = input(); value.user.defaultBudget = 5000;
    for (const quantity of [1, 20]) { value.quantity = quantity; expect(checkDishGuardrails(value).allowed).toBe(true); }
  });
  for (const price of [0, -1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    it(`rejects invalid rupee price ${price}`, () => {
      const value = input(); value.dish.price = price;
      expect(() => checkDishGuardrails(value)).toThrow(RangeError);
    });
  }
});

describe('data helpers', () => {
  it('normalizes all known synonyms without losing unknown allergens', () => {
    const raw = [' Groundnut ', 'groundnuts', 'peanuts', 'peanut', 'MILK', 'lactose', 'dairy', 'tree nuts', 'nuts', 'tree_nut', 'wheat', 'gluten', 'eggs', 'egg', 'soya', 'soy', ' Sesame '];
    expect(normalizeAllergens(raw)).toEqual(['peanut', 'dairy', 'tree_nut', 'gluten', 'egg', 'soy', 'sesame']);
    expect(raw[0]).toBe(' Groundnut '); expect(normalizeAllergens([])).toEqual([]);
  });
  it('expands broad terms and normalizes mixed separators idempotently', () => {
    const normalized = normalizeAllergens([' TREE__ - NUT ', '  NUTS  ', 'Cashews', 'PRAWN', 'Maida', 'PEANUT---BUTTER', 'Ghee', 'TOFU', 'eggs']);
    expect(normalized).toEqual(['tree_nut', 'peanut', 'shellfish', 'gluten', 'dairy', 'soy', 'egg']);
    expect(normalizeAllergens(normalized)).toEqual(normalized);
    expect(normalizeAllergens(['nuts'])).toEqual(['peanut', 'tree_nut']);
  });
  it('strips control and formatting characters, collapses whitespace, and truncates', () => {
    expect(sanitizeCatalogText('  Paneer\u0000\t\n  Tikka\u007f\u202e  ')).toBe('Paneer Tikka');
    expect(sanitizeCatalogText('a \u0000 b')).toBe('a b');
    expect(sanitizeCatalogText('a'.repeat(130))).toHaveLength(120);
    expect(sanitizeCatalogText('abc def', 4)).toBe('abc ');
    expect(sanitizeCatalogText('abc', 0)).toBe('');
    expect(sanitizeCatalogText('')).toBe('');
    expect(() => sanitizeCatalogText('abc', -1)).toThrow(RangeError);
  });
  it('omits both description keys while preserving other fields and the input', () => {
    const restaurant = { id: 'R001', name: 'Example', descriptionRaw: 'raw', description: 'legacy' };
    expect(stripUntrustedRestaurantFields(restaurant)).toEqual({ id: 'R001', name: 'Example' });
    expect(restaurant.descriptionRaw).toBe('raw');
    expect(stripUntrustedRestaurantFields({ id: 'R002', description: undefined })).toEqual({ id: 'R002' });
  });
});
