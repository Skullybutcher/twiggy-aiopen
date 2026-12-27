import type { ChatAction } from './chat/PreviewApprovalCard';

const blocked = /\b(also|add|remove|delete|change|swap|edit|instead|but|except|without|extra|cancel|stop|wait|hold|no|nope|nahi|mat|ruko)\b/;
const confirmations = new Set([
  'yes', 'yeah', 'yep', 'sure', 'confirm', 'confirmed', 'ok', 'okay', 'done', 'haan', 'ha', 'theek hai', 'thik hai',
  'place order', 'place the order', 'confirm order', 'yes confirm', 'yes place the order', 'yes confirm order',
  'confirm and place order', 'go ahead and place it', 'okay go ahead and place it', 'please place the order',
  'looks good place it', 'order it', 'place it', 'book it', 'haan order kar do', 'haan place kar do',
  'haan confirm kar do', 'order kar do', 'confirm kar do',
]);

export function spokenApproval(transcript: string): ChatAction | undefined {
  const phrase = transcript.toLowerCase().replace(/^[\s.,!?]+|[\s.,!?]+$/g, '').replace(/[,\s]+/g, ' ');
  if (phrase.split(' ').length > 10) return;
  if (blocked.test(phrase)) {
    if (/^(?:cancel|no|nahi|cancel order|mat karo)$/.test(phrase)) return 'reject';
    return;
  }
  if (confirmations.has(phrase)) return 'confirm';
}

export function isExplicitVoiceConfirmation(transcript: string): boolean {
  const phrase = transcript.toLowerCase().replace(/^[\s.,!?]+|[\s.,!?]+$/g, '').replace(/[,\s]+/g, ' ');
  return /^(?:confirm order|yes confirm(?: order)?|confirm and place order|(?:yes |please )?place (?:the )?order|(?:(?:okay )?go ahead and |looks good )?place it|order it|book it|(?:haan )?(?:order|place|confirm) kar do)$/.test(phrase);
}
