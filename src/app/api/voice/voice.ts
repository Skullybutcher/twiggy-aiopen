import { rateLimit } from '@/lib/rate-limit';
import { assertSameOrigin, authErrorResponse, getSessionUser } from '@/services/auth';

export async function authorizeVoice(request: Request) {
  try {
    const user = await getSessionUser(request);
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    assertSameOrigin(request);
    return rateLimit('chat', `voice:${user.userId}`);
  } catch (error) {
    return authErrorResponse(error);
  }
}

export async function groqAudio(request: Request, endpoint: 'speech' | 'transcriptions', body: FormData | string) {
  const key = process.env.GROQ_API_KEY?.trim();
  if (!key) return;
  const response = await fetch(`https://api.groq.com/openai/v1/audio/${endpoint}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, ...(typeof body === 'string' && { 'Content-Type': 'application/json' }) },
    body, signal: AbortSignal.any([request.signal, AbortSignal.timeout(20_000)]), cache: 'no-store',
  }).catch(() => undefined);
  if (response?.ok) return response;
}
