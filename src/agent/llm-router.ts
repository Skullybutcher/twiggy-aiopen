import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createGroq } from '@ai-sdk/groq';
import { generateText, streamText } from 'ai';
import type { ModelMessage, ToolSet } from 'ai';
import { setTimeout as delay } from 'node:timers/promises';

type HostedProvider = 'gemini' | 'groq';
export type GenieProvider = HostedProvider | 'fallback';
export type ProviderStage = 'primary' | 'secondary' | 'groq';
export interface ProviderKeys {
  GEMINI_API_KEY?: string;
  GROQ_API_KEY?: string;
}

const missingKey = { gemini: 'Gemini key missing', groq: 'Groq key missing' };
export const noProviderKeysReason = `${missingKey.gemini} · ${missingKey.groq}`;

function normalizedError(error: unknown): number | 'TIMEOUT' | null {
  for (let depth = 0; depth < 4 && error != null; depth++) {
    const value = typeof error === 'object'
      ? error as { status?: unknown; statusCode?: unknown; code?: unknown; message?: unknown; name?: unknown; cause?: unknown }
      : { message: error };
    for (const candidate of [value.status, value.statusCode, value.code]) {
      if ((typeof candidate === 'number' || typeof candidate === 'string') && /^[45]\d{2}$/.test(String(candidate))) {
        return Number(candidate);
      }
    }
    const hint = [value.status, value.code, value.name, value.message]
      .filter((entry): entry is string => typeof entry === 'string').join(' ');
    if (/\b(?:503|unavailable|overloaded)\b/i.test(hint)) return 503;
    if (/\b(?:429|resource[_ ]exhausted)\b/i.test(hint)) return 429;
    if (/\b504\b/i.test(hint)) return 504;
    if (/aborterror|timeout|timed?[-_ ]out|etimedout|deadline[_ ]exceeded/i.test(hint)) return 'TIMEOUT';
    error = value.cause;
  }
  return null;
}

export function isRetryableOrFailoverError(error: unknown): boolean {
  const status = normalizedError(error);
  return status === 429 || status === 503 || status === 504 || status === 'TIMEOUT';
}

export type Routed<T> = (
  { provider: HostedProvider; stage: ProviderStage; model: string; output: T } |
  { provider: 'fallback'; model: 'offline' }
) & { fallbackReason?: string };

export async function routeLlm<T>(
  attempt: (provider: HostedProvider, apiKey: string, model: string) => Promise<T>,
  keys: ProviderKeys = { GEMINI_API_KEY: process.env.GEMINI_API_KEY, GROQ_API_KEY: process.env.GROQ_API_KEY },
  startAt: ProviderStage = 'primary',
  phase: 'initial' | 'tool_followup' = 'initial',
  signal?: AbortSignal,
): Promise<Routed<T>> {
  const primary = process.env.GEMINI_MODEL?.trim() || 'gemini-3.5-flash-lite';
  const secondary = process.env.GEMINI_FALLBACK_MODEL?.trim() || 'gemini-3.8-flash';
  const groq = process.env.GROQ_MODEL?.trim() || 'openai/gpt-oss-120b';
  const stages = [
    { stage: 'primary', provider: 'gemini', model: primary, key: keys.GEMINI_API_KEY },
    { stage: 'secondary', provider: 'gemini', model: secondary, key: keys.GEMINI_API_KEY },
    { stage: 'groq', provider: 'groq', model: groq, key: keys.GROQ_API_KEY },
  ] as const;
  const reasons = new Set<string>();
  for (const { stage, provider, model, key: credential } of stages.slice(stages.findIndex(({ stage }) => stage === startAt))) {
    if (stage === 'secondary' && secondary === primary) continue;
    const key = credential?.trim();
    if (!key) {
      reasons.add(missingKey[provider]);
      continue;
    }
    const safeModel = /^[a-z0-9][a-z0-9._/-]{0,95}$/i.test(model) &&
      ![keys.GEMINI_API_KEY, keys.GROQ_API_KEY].some((secret) => secret?.trim() && model.includes(secret.trim()))
      ? model : 'custom';
    const label = stage === 'primary' ? 'Gemini' : stage === 'secondary' ? 'Secondary Gemini' : 'Groq';
    for (let retry = 0; retry <= 1; retry++) {
      const started = Date.now();
      try {
        signal?.throwIfAborted();
        const output = await attempt(provider, key, model);
        return { provider, stage, model: safeModel, output, ...(reasons.size ? { fallbackReason: [...reasons].join(' · ') } : {}) };
      } catch (error) {
        signal?.throwIfAborted();
        const status = normalizedError(error);
        // SDK errors may contain credentials, tool results or request contents. Log only fixed labels and normalized statuses.
        const message = status === 429 ? `${label} rate-limited (429)` : status === 'TIMEOUT'
          ? `${label} request timed out` : status ? `${label} error (${status})` : `${label} unavailable`;
        console.warn('genie.provider_failure', { provider, model: safeModel, phase, status, message, elapsedMs: Date.now() - started });
        if (stage === 'primary' && retry === 0 && isRetryableOrFailoverError(error) && (status === 429 || status === 503)) {
          await delay(400 + Math.floor(Math.random() * 401), undefined, { signal });
          continue;
        }
        reasons.add(message);
        break;
      }
    }
  }
  return { provider: 'fallback', model: 'offline', fallbackReason: [...reasons].join(' · ') };
}

export function generateGenieStep(
  provider: HostedProvider, apiKey: string, modelId: string, system: string, messages: ModelMessage[], tools: ToolSet, signal: AbortSignal,
  respondOnly = false,
) {
  return generateText(stepOptions(provider, apiKey, modelId, system, messages, tools, signal, respondOnly));
}

function stepOptions(
  provider: HostedProvider, apiKey: string, modelId: string, system: string, messages: ModelMessage[], tools: ToolSet,
  signal: AbortSignal, respondOnly: boolean,
) {
  // Tools here have schemas only. The caller executes proposals after the provider has settled.
  return {
    model: provider === 'gemini' ? createGoogleGenerativeAI({ apiKey })(modelId) : createGroq({ apiKey })(modelId),
    system, messages, tools, maxRetries: 0, maxOutputTokens: 1024,
    ...(respondOnly ? { toolChoice: 'none' as const } : {}),
    abortSignal: signal,
  };
}

export async function streamGenieStep(
  provider: HostedProvider, apiKey: string, modelId: string, system: string, messages: ModelMessage[], tools: ToolSet,
  signal: AbortSignal, respondOnly: boolean, onText: (text: string) => void,
) {
  const step = streamText({
    ...stepOptions(provider, apiKey, modelId, system, messages, tools, signal, respondOnly),
    onError: () => {}, // routeLlm logs normalized diagnostics once per failure.
  });
  for await (const part of step.fullStream) {
    if (part.type === 'error') throw part.error;
    if (part.type === 'abort') throw signal.reason ?? new DOMException('Provider aborted', 'AbortError');
    if (part.type === 'text-delta') onText(part.text);
  }
  signal.throwIfAborted();
  const [text, toolCalls, response, totalUsage, finishReason] = await Promise.all([
    step.text, step.toolCalls, step.response, step.totalUsage, step.finishReason,
  ]);
  if (finishReason === 'error') throw new Error('Provider stream ended with an error');
  return { text, toolCalls, response, totalUsage };
}
