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
const modelName = (provider: HostedProvider) => {
  const configured = provider === 'gemini' ? process.env.GEMINI_MODEL : process.env.GROQ_MODEL;
  return configured?.trim() || (provider === 'gemini' ? geminiModel : groqModel);
};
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
  phase: 'initial' | 'tool_followup' = 'initial',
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
    for (let retry = 0; retry <= 1; retry++) {
      const started = Date.now();
      try {
        const output = await attempt(provider, key);
        return { provider, output, ...(reasons.length ? { fallbackReason: reasons.join(' · ') } : {}) };
      } catch (error) {
        // Provider errors can contain request data. Only surface a label and a validated HTTP status.
        const rawStatus = typeof error === 'object' && error !== null && 'statusCode' in error ? error.statusCode : undefined;
        const status = typeof rawStatus === 'number' && Number.isInteger(rawStatus) && rawStatus >= 400 && rawStatus <= 599
          ? rawStatus : undefined;
        const label = providerLabels[provider];
        const timedOut = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
        const message = status === 429 ? `${label} rate-limited (429)` : status ? `${label} error (${status})`
          : timedOut ? `${label} request timed out` : `${label} unavailable`;
        const model = modelName(provider);
        console.warn('genie.provider_failure', {
          provider, model: /^[a-z0-9][a-z0-9._/-]{0,95}$/i.test(model) && !model.includes(key) ? model : 'custom',
          phase, httpStatus: status, errorCode: timedOut ? 'TIMEOUT' : status ? 'HTTP_ERROR' : 'PROVIDER_ERROR',
          message, elapsedMs: Date.now() - started,
        });
        if (provider === 'gemini' && retry === 0 && (status === 429 || status === 503)) {
          await new Promise((resolve) => setTimeout(resolve, 300));
          continue;
        }
        reasons.push(message);
        break;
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
    ? createGoogleGenerativeAI({ apiKey })(modelName(provider))
    : createGroq({ apiKey })(modelName(provider));
  // Tools here have schemas only. The caller executes proposals after the provider has settled.
  return generateText({
    model, system, messages, tools, maxRetries: 0, maxOutputTokens: 1024,
    ...(respondOnly ? { toolChoice: 'none' as const } : {}),
    abortSignal: AbortSignal.any([signal, AbortSignal.timeout(18000)]),
  });
}
