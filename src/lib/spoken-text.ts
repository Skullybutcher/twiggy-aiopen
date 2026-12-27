export function spokenText(text: string) {
  return text.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/₹/g, ' rupees ')
    .replace(/[^\p{L}\p{M}\p{N}\s.,!?'-]/gu, ' ').replace(/\s+/g, ' ').trim();
}
