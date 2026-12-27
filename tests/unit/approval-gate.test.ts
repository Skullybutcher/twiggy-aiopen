import { describe, expect, it } from 'vitest';
import { classifyApprovalIntent, decideApproval, extractSessionConstraints } from '@/domain/approval';

describe('approval intent', () => {
  it.each(['yes', ' Yes Please! ', 'confirm', 'PLACE ORDER.', 'go ahead', 'confirm order', 'proceed', 'confirm and place order', 'haan', 'haan confirm karo', 'confirm karo'])(
    'approves the complete message %j', (text) => expect(classifyApprovalIntent(text)).toBe('approve'),
  );
  it.each(['no', 'cancel', 'wait', 'stop', 'change', 'remove the fries'])(
    'rejects %j', (text) => expect(classifyApprovalIntent(text)).toBe('reject'),
  );
  it.each(['yes, add garlic bread', 'haan, also add a coke', 'haan confirm karo and add a coke', 'confirm karo but make it two', 'confirm and place order but make it two', 'yes but make it two', 'maybe', 'how much is it?', 'yes?', 'do not confirm', ''])(
    'does not treat %j as approval', (text) => expect(classifyApprovalIntent(text)).toBe('other'),
  );
});

describe('explicit session constraints', () => {
  it('extracts peanuts and ETA without mistaking the budget for an ETA', () => {
    expect(extractSessionConstraints('order something spicy under 300 in 30 minutes, no peanuts'))
      .toEqual({ excludedAllergens: ['peanut'], maxEtaMinutes: 30 });
  });
  it('normalizes known allergens in mixed lists and takes the shortest ETA', () => {
    expect(extractSessionConstraints('Without dairy and eggs; nut-free; allergic to cashew and sesame. Under 25 mins, within 20 min.'))
      .toEqual({ excludedAllergens: ['dairy', 'egg', 'peanut', 'tree_nut'], maxEtaMinutes: 20 });
    expect(extractSessionConstraints('no peanuts, no milk and no groundnuts'))
      .toEqual({ excludedAllergens: ['peanut', 'dairy'], maxEtaMinutes: null });
  });
  it.each(['no onions please', 'no spice please', 'no sugar', 'no coke', 'I have no idea what to eat'])(
    'ignores unknown allergen phrases such as %j',
    (text) => expect(extractSessionConstraints(text).excludedAllergens).toEqual([]),
  );
  it.each([
    ['no peanuts', ['peanut']],
    ['no cashew', ['tree_nut']],
    ['nut-free', ['peanut', 'tree_nut']],
    ['without dairy', ['dairy']],
    ['no onions, peanut butter and seafood', ['peanut', 'shellfish']],
    ['tree-nuts-free and without paneer', ['tree_nut', 'dairy']],
  ])('persists known aliases in %j', (text, expected) => {
    expect(extractSessionConstraints(text).excludedAllergens).toEqual(expected);
  });
  it('ignores incidental words and invalid time caps', () => {
    for (const text of ['no problem', 'order under 300', 'delay in 0 minutes', 'in 2.5 minutes', 'it contains peanuts']) {
      expect(extractSessionConstraints(text)).toEqual({ excludedAllergens: [], maxEtaMinutes: null });
    }
  });
});

describe('approval gate decisions', () => {
  const pending = {
    pendingConfirmationId: 'preview-1', pendingTotal: 2001,
    pendingRequiresHighValueAck: true, highValuePrompted: false,
  };
  it('requires two affirmative turns on a high-value preview', () => {
    expect(decideApproval(pending, { userText: 'yes' }))
      .toEqual({ action: 'ask_high_value_confirm', confirmationId: 'preview-1', total: 2001 });
    const prompted = { ...pending, highValuePrompted: true };
    expect(decideApproval(prompted, { userText: 'yes' }))
      .toEqual({ action: 'place_order', confirmationId: 'preview-1', highValueAck: true });
    expect(decideApproval(prompted, { highValueConfirmButton: true }))
      .toEqual({ action: 'place_order', confirmationId: 'preview-1', highValueAck: true });
  });
  it('won’t let an early high-value button bypass the first confirmation turn', () => {
    expect(decideApproval(pending, { highValueConfirmButton: true }).action).toBe('ask_high_value_confirm');
    expect(decideApproval({ ...pending, pendingRequiresHighValueAck: false }, { userText: 'yes' }).action)
      .toBe('ask_high_value_confirm');
  });
  it('approves a standard order with the confirm button and no high-value acknowledgement', () => {
    expect(decideApproval({ ...pending, pendingTotal: 2000, pendingRequiresHighValueAck: false }, { explicitConfirmButton: true }))
      .toEqual({ action: 'place_order', confirmationId: 'preview-1', highValueAck: false });
  });
  it('requires a pending preview and gives cancellation or mixed intent priority over button flags', () => {
    expect(decideApproval({ ...pending, pendingConfirmationId: null }, { userText: 'yes' })).toEqual({ action: 'none' });
    expect(decideApproval(pending, { userText: 'yes, add fries', explicitConfirmButton: true })).toEqual({ action: 'none' });
    expect(decideApproval(pending, { userText: 'wait', highValueConfirmButton: true })).toEqual({ action: 'reject' });
  });
});
