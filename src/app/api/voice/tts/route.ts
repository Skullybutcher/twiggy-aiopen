import { spokenText } from '@/lib/spoken-text';
import { authorizeVoice, groqAudio } from '../voice';

export async function POST(request: Request) {
  const denied = await authorizeVoice(request);
  if (denied) return denied;
  const body = await request.json().catch(() => null);
  const input = typeof body?.text === 'string' ? spokenText(body.text) : '';
  if (!input || input.length > 200) return Response.json({ error: 'Use 1–200 spoken characters.' }, { status: 400 });
  const audio = await groqAudio(request, 'speech', JSON.stringify({
    model: 'canopylabs/orpheus-v1-english', input, voice: 'autumn', response_format: 'wav',
  }));
  if (!audio?.body) return Response.json({ error: 'Speech unavailable.' }, { status: 503 });
  return new Response(audio.body, { headers: { 'Content-Type': 'audio/wav', 'Cache-Control': 'no-store' } });
}
