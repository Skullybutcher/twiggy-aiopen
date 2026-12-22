import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createGroq } from '@ai-sdk/groq';
import { generateText } from 'ai';
import type { ModelMessage, ToolSet } from 'ai';

type HostedProvider = 'gemini' | 'groq';
export type GenieProvider = HostedProvider | 'fallback';
export interface ProviderKeys {
  GEMINI_API_KEY?: string;
  GROQ_API_KEY?: string;
}

const geminiModel = 'gemini-3.5-flash-lite';
const groqModel = 'openai/gpt-oss-20b';
const providerLabels = { gemini: 'Gemini', groq: 'Groq' };
const missingKey = { gemini: 'Gemini key missing', groq: 'Groq key missing' };
export const noProviderKeysReason = `${missingKey.gemini} · ${missingKey.groq}`;

export type Routed<T> = ({ provider: HostedProvider; output: T } | { provider: 'fallback' }) & { fallbackReason?: string };

export async function routeLlm<T>(
  attempt: (provider: HostedProvider, apiKey: string) => Promise<T>,
  keys: ProviderKeys = {
    GEMINI_API_KEY: process.env.GEMINI_API_KEY, GROQ_API_KEY: process.env.GROQ_API_KEY,
  },
  startAt: HostedProvider = 'gemini',
): Promise<Routed<T>> {
  const candidates = [
    ['gemini', keys.GEMINI_API_KEY],
    ['groq', keys.GROQ_API_KEY],
  ] as const;
  const reasons: string[] = [];
  for (const [provider, credential] of candidates) {
    if (provider === 'gemini' && startAt === 'groq') continue;
    const key = credential?.trim();
    if (!key) {
      reasons.push(missingKey[provider]);
      continue;
    }
    try {
      const output = await attempt(provider, key);
      return { provider, output, ...(reasons.length ? { fallbackReason: reasons.join(' · ') } : {}) };
    } catch (error) {
      // Provider errors can contain request data. Only surface a label and a validated HTTP status.
      const status = typeof error === 'object' && error !== null && 'statusCode' in error ? error.statusCode : undefined;
      const label = providerLabels[provider];
      if (status === 429) {
        reasons.push(`${label} rate-limited (429)`);
        await new Promise((resolve) => setTimeout(resolve, 100));
      } else {
        reasons.push(typeof status === 'number' && Number.isInteger(status) && status >= 400 && status <= 599
          ? `${label} error (${status})` : `${label} unavailable`);
      }
    }
  }
  return { provider: 'fallback', fallbackReason: reasons.join(' · ') };
}

export function generateGenieStep(
  provider: HostedProvider, apiKey: string, system: string, messages: ModelMessage[], tools: ToolSet, signal: AbortSignal,
  respondOnly = false,
) {
  const model = provider === 'gemini'
    ? createGoogleGenerativeAI({ apiKey })(process.env.GEMINI_MODEL?.trim() || geminiModel)
    : createGroq({ apiKey })(process.env.GROQ_MODEL?.trim() || groqModel);
  // Tools here have schemas only. The caller executes proposals after the provider has settled.
  return generateText({
    model, system, messages, tools, maxRetries: 0, maxOutputTokens: 1024,
    ...(respondOnly ? { toolChoice: 'none' as const } : {}),
    abortSignal: AbortSignal.any([signal, AbortSignal.timeout(6500)]),
  });
}
