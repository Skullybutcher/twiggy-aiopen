import { normalizeAllergens, tightenEtaLimit } from './guardrails';

const affirmatives = new Set(['yes', 'yes please', 'confirm', 'place order', 'go ahead', 'confirm order', 'proceed', 'confirm and place order', 'haan', 'haan confirm karo', 'confirm karo']);

export function classifyApprovalIntent(text: string): 'approve' | 'reject' | 'other' {
  // Preserve question marks: "yes?" is not an affirmative.
  const message = text.trim().toLowerCase().replace(/\s+/g, ' ').replace(/[.!]+$/, '').trimEnd();
  if (affirmatives.has(message)) return 'approve';
  if (/^no(?: thanks| thank you)?$/.test(message) || /^(?:cancel|wait|stop|change|remove)\b/.test(message)) return 'reject';
  return 'other';
}

export type SessionConstraints = { excludedAllergens: string[]; maxEtaMinutes: number | null };

const exclusion = /\b(?:no|without|allergic\s+to|allergy\s+to)\s+|\b((?:tree[\s_-]+nuts?|peanut[\s_-]+butter|[a-z]+))[\s_-]+free\b/gi;
const clauseEnd = /[.!?;\n]|\b(?:but|unless|please|with|in|under|within|from|on|for)\b/i;
const unrelated = /^(?:no\b|without\b|allergic\b|allergy\b|more than\b|later than\b|problem\b|thanks\b|thank you\b|worries\b|preference\b|restrictions\b|allergies\b|add\b|order\b|deliver\b)/i;
// Normalization preserves unknown terms for explicit guardrail inputs. Chat infers only canonical exclusions.
const canonicalAllergens = new Set(['dairy', 'egg', 'gluten', 'peanut', 'shellfish', 'soy', 'tree_nut']);

export function extractSessionConstraints(text: string): SessionConstraints {
  const allergens: string[] = [];
  for (const match of text.matchAll(exclusion)) {
    if (match[1]) {
      allergens.push(match[1]);
      continue;
    }
    const clause = text.slice(match.index + match[0].length).split(clauseEnd, 1)[0];
    for (const part of clause.split(/,|\band\b|\bor\b/i)) {
      const term = part.trim();
      if (unrelated.test(term)) break;
      if (term) allergens.push(term);
    }
  }

  let maxEtaMinutes: number | null = null;
  for (const [, digits] of text.matchAll(/\b(?:in|under|within|no more than|at most)\s+(\d+)\s*(?:minutes?|mins?)\b/gi)) {
    const minutes = Number(digits);
    if (minutes > 0 && minutes <= 2147483647) maxEtaMinutes = tightenEtaLimit(maxEtaMinutes, minutes);
  }
  return { excludedAllergens: normalizeAllergens(allergens).filter((term) => canonicalAllergens.has(term)), maxEtaMinutes };
}

export interface PendingApproval {
  pendingConfirmationId: string | null;
  pendingTotal: number | null;
  pendingRequiresHighValueAck: boolean;
  highValuePrompted: boolean;
}

export interface ApprovalInput {
  userText?: string;
  explicitConfirmButton?: boolean;
  highValueConfirmButton?: boolean;
}

export type ApprovalDecision =
  | { action: 'none' }
  | { action: 'reject' }
  | { action: 'ask_high_value_confirm'; confirmationId: string; total: number }
  | { action: 'place_order'; confirmationId: string; highValueAck: boolean };

export function decideApproval(pending: PendingApproval, input: ApprovalInput): ApprovalDecision {
  const { pendingConfirmationId: confirmationId, pendingTotal: total } = pending;
  if (!confirmationId || total === null) return { action: 'none' };

  const text = input.userText?.trim() ?? '';
  const intent = classifyApprovalIntent(text);
  if (intent === 'reject') return { action: 'reject' };
  if (text && intent !== 'approve') return { action: 'none' };

  const highValue = pending.pendingRequiresHighValueAck || total > 2000;
  if (intent !== 'approve' && input.explicitConfirmButton !== true && !(highValue && input.highValueConfirmButton === true)) {
    return { action: 'none' };
  }
  if (highValue && !pending.highValuePrompted) return { action: 'ask_high_value_confirm', confirmationId, total };
  return { action: 'place_order', confirmationId, highValueAck: highValue };
}
