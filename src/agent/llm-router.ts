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

export async function routeLlm<T>(
  attempt: (provider: HostedProvider, apiKey: string) => Promise<T>,
  keys: ProviderKeys = {
    GEMINI_API_KEY: process.env.GEMINI_API_KEY, GROQ_API_KEY: process.env.GROQ_API_KEY,
  },
): Promise<{ provider: HostedProvider; output: T } | { provider: 'fallback' }> {
  const candidates = [
    ['gemini', keys.GEMINI_API_KEY],
    ['groq', keys.GROQ_API_KEY],
  ] as const;
  for (const [provider, credential] of candidates) {
    const key = credential?.trim();
    if (!key) continue;
    try {
      return { provider, output: await attempt(provider, key) };
    } catch (error) {
      // Provider errors can contain request data. Fail over without logging them.
      if (typeof error === 'object' && error !== null && 'statusCode' in error && error.statusCode === 429) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    }
  }
  return { provider: 'fallback' };
}

export function generateGenieStep(
  provider: HostedProvider, apiKey: string, system: string, messages: ModelMessage[], tools: ToolSet, signal: AbortSignal,
) {
  const model = provider === 'gemini'
    ? createGoogleGenerativeAI({ apiKey })(geminiModel)
    : createGroq({ apiKey })(groqModel);
  // Tools here have schemas only. The caller executes proposals after the provider has settled.
  return generateText({
    model, system, messages, tools, maxRetries: 0, maxOutputTokens: 1024,
    abortSignal: AbortSignal.any([signal, AbortSignal.timeout(6500)]),
  });
}
