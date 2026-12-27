import { authorizeVoice, groqAudio } from '../voice';

const maxBytes = 5 * 1024 * 1024;
const formats = new Map([['audio/webm', 'webm'], ['audio/ogg', 'ogg'], ['audio/wav', 'wav'], ['audio/x-wav', 'wav']]);

export async function POST(request: Request) {
  const denied = await authorizeVoice(request);
  if (denied) return denied;
  const tooLarge = () => Response.json({ error: 'Recording exceeds 5 MB.' }, { status: 413 });
  if (Number(request.headers.get('content-length')) > maxBytes + 4096) return tooLarge();
  const form = await request.formData().catch(() => null);
  const audio = form?.get('audio');
  if (!(audio instanceof File) || !audio.size) return Response.json({ error: 'Recording required.' }, { status: 400 });
  if (audio.size > maxBytes) return tooLarge();
  const extension = formats.get(audio.type.split(';')[0]);
  if (!extension) return Response.json({ error: 'Use WebM, Ogg or WAV audio.' }, { status: 400 });
  const body = new FormData();
  body.set('file', audio, `recording.${extension}`);
  body.set('model', 'whisper-large-v3-turbo');
  const response = await groqAudio(request, 'transcriptions', body);
  const result = await response?.json().catch(() => null);
  if (typeof result?.text !== 'string') return Response.json({ error: 'Transcription unavailable.' }, { status: 503 });
  return Response.json({ text: result.text.trim() }, { headers: { 'Cache-Control': 'no-store' } });
}
