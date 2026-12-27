import { afterEach, expect, it, vi } from 'vitest';
import { POST as stt } from '@/app/api/voice/stt/route';
import { POST as tts } from '@/app/api/voice/tts/route';
import { buildGenieSystemPrompt } from '@/agent/genie';
import { getSessionUser } from '@/services/auth';

vi.mock('@/services/auth', async (load) => ({
  ...await load<typeof import('@/services/auth')>(), getSessionUser: vi.fn(),
}));

const request = (body: BodyInit) => new Request('http://localhost/api/voice', { method: 'POST', body });
const user = { userId: 'voice-fixture', email: 'voice@example.com' };
afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it('requires a session before parsing either voice request', async () => {
  vi.mocked(getSessionUser).mockResolvedValue(null);
  expect((await stt(request('invalid'))).status).toBe(401);
  expect((await tts(request('invalid'))).status).toBe(401);
});

it('rejects invalid audio and forwards a valid recording to Whisper', async () => {
  vi.mocked(getSessionUser).mockResolvedValue(user);
  vi.stubEnv('GROQ_API_KEY', 'test');
  const upstream = vi.fn(async (_url: string, _options: RequestInit) => Response.json({ text: '  veg dikhao ' }));
  vi.stubGlobal('fetch', upstream);
  const form = new FormData();
  expect((await stt(request(form))).status).toBe(400);
  form.set('audio', new Blob(['invalid'], { type: 'text/plain' }));
  expect((await stt(request(form))).status).toBe(400);
  form.set('audio', new Blob([new Uint8Array(5 * 1024 * 1024 + 1)], { type: 'audio/webm' }));
  expect((await stt(request(form))).status).toBe(413);
  form.set('audio', new Blob(['OggS'], { type: 'audio/ogg' }));
  expect(await (await stt(request(form))).json()).toEqual({ text: 'veg dikhao' });
  expect((upstream.mock.calls[0][1].body as FormData).get('model')).toBe('whisper-large-v3-turbo');
});

it('cleans speech input, rejects empty text and signals fallback on Groq rate limits', async () => {
  vi.mocked(getSessionUser).mockResolvedValue(user);
  vi.stubEnv('GROQ_API_KEY', 'test');
  const upstream = vi.fn(async (_url: string, _options: RequestInit) => new Response(null, { status: 429 }));
  vi.stubGlobal('fetch', upstream);
  expect((await tts(request(JSON.stringify({ text: '  ' })))).status).toBe(400);
  expect((await tts(request(JSON.stringify({ text: '**Total** ₹300 ✅' })))).status).toBe(503);
  expect(JSON.parse(String(upstream.mock.calls[0][1].body))).toMatchObject({
    model: 'canopylabs/orpheus-v1-english', input: 'Total rupees 300', response_format: 'wav',
  });
});

it('adds spoken instructions only for voice turns', () => {
  expect(buildGenieSystemPrompt('context')).not.toContain('Live Voice Mode');
  expect(buildGenieSystemPrompt('context', true)).toContain("say 'confirm order'");
});
