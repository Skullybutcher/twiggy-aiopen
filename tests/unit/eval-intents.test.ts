import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import intents from '../eval/intents.json';

const distribution = {
  happy: 8, guardrails: 8, commerce: 8, confirmation: 6, genie: 6, security: 4,
};

describe('evaluation intent manifest', () => {
  it('defines exactly 40 unique, executable intents with the required category distribution', () => {
    const schema = z.array(z.strictObject({
      id: z.string().regex(/^[a-z]+-\d{2}$/),
      category: z.enum(['happy', 'guardrails', 'commerce', 'confirmation', 'genie', 'security']),
      description: z.string().min(15),
      mode: z.enum(['contract', 'genie', 'domain', 'service']),
      expectedOutcome: z.enum(['allowed', 'blocked', 'invariant']),
      assertions: z.array(z.string().min(5)).min(1),
    })).length(40);
    const parsed = schema.parse(intents);
    expect(new Set(parsed.map(({ id }) => id)).size).toBe(40);
    for (const [category, count] of Object.entries(distribution)) {
      expect(parsed.filter((intent) => intent.category === category)).toHaveLength(count);
    }
    expect(parsed.filter(({ mode }) => mode === 'genie').length).toBeGreaterThanOrEqual(6);
  });
});
