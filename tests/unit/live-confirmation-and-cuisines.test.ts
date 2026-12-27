import { expect, it } from 'vitest';
import { isExplicitVoiceConfirmation, spokenApproval } from '@/components/liveConfirmation';
import { extractCuisines } from '@/components/restaurants/cuisines';

it('recognizes short English and Hinglish confirmations with Whisper punctuation', () => {
  for (const phrase of ['Yes, place the order.', 'Okay, go ahead and place it!', 'Haan, confirm kar do.',
    '  ? YES   confirm order ! ', 'theek hai', 'book it', 'confirmed', 'order kar do']) {
    expect(spokenApproval(phrase)).toBe('confirm');
  }
});

it('rejects modifications, ambiguous replies and long statements', () => {
  for (const phrase of ['Yes, also add a coke', 'Yes, change it to 2', 'No, cancel it', 'Yes but wait',
    'I think we should probably go ahead and place it now', 'maybe place it', 'yes without peanuts']) {
    expect(spokenApproval(phrase)).toBeUndefined();
  }
});

it('routes explicit cancellation separately', () => {
  for (const phrase of ['cancel', 'no', 'Nahi!', 'cancel order', 'mat karo']) {
    expect(spokenApproval(phrase)).toBe('reject');
  }
});

it.each(['confirm order', 'yes confirm', 'confirm and place order', ' YES, confirm order! ', 'Haan, confirm kar do.'])(
  'accepts explicit voice confirmation %s', phrase => expect(isExplicitVoiceConfirmation(phrase)).toBe(true),
);

it.each(['confirm', 'yes', 'haan', 'confirm order and add a coke', 'yes confirm but remove fries', 'maybe confirm order'])(
  'rejects incomplete or mixed voice confirmation %s', phrase => expect(isExplicitVoiceConfirmation(phrase)).toBe(false),
);

it('derives sorted, case-insensitive cuisine choices from the full restaurant set', () => {
  const rows = ['  south indian ', 'SOUTH INDIAN', 'Chinese', '  ', 'biryani', 'chinese']
    .map(cuisine => ({ cuisine }));
  expect(extractCuisines(rows)).toEqual(['Biryani', 'Chinese', 'South Indian']);
  expect(extractCuisines([])).toEqual([]);
});
