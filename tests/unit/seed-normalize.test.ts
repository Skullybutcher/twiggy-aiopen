import { describe, expect, it } from 'vitest';
import { normalizeAllergens } from '@/db/seed';

describe('normalizeAllergens', () => {
  it('trims and lowercases without mutating the input', () => {
    const raw = [' DAIRY ', ' Soy', 'shellfish '];
    expect(normalizeAllergens(raw)).toEqual(['dairy', 'soy', 'shellfish']);
    expect(raw).toEqual([' DAIRY ', ' Soy', 'shellfish ']);
  });

  it('maps all specified synonyms and deduplicates after normalization', () => {
    expect(normalizeAllergens([
      'groundnut', 'groundnuts', ' PEANUTS ', 'peanut',
      'tree nuts', 'nuts', 'tree_nut', 'milk', 'lactose', 'dairy',
      'wheat', 'gluten', 'eggs', 'egg', 'soya', 'soy',
    ])).toEqual(['peanut', 'tree_nut', 'dairy', 'gluten', 'egg', 'soy']);
  });

  it('preserves unknown allergen names and returns an empty array for empty input', () => {
    expect(normalizeAllergens([' Sesame ', 'sesame'])).toEqual(['sesame']);
    expect(normalizeAllergens([])).toEqual([]);
  });
});
