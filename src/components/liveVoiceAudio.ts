import { spokenText } from '@/lib/spoken-text';

export async function recordVoice(signal: AbortSignal, onLevel: (level: number) => void, onStop: (stop: () => void) => void) {
  const mimeType = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/webm', 'audio/wav']
    .find(type => window.MediaRecorder?.isTypeSupported(type));
  if (!mimeType || !navigator.mediaDevices?.getUserMedia || !window.AudioContext) {
    throw new Error('Live voice needs a browser with microphone recording support.');
  }
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  let context: AudioContext | undefined;
  let recorder: MediaRecorder | undefined;
  let frame = 0;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    cancelAnimationFrame(frame);
    if (recorder?.state === 'recording') recorder.stop();
    stream.getTracks().forEach(track => track.stop());
    void context?.close();
  };
  try {
    signal.throwIfAborted();
    context = new AudioContext();
    const analyser = context.createAnalyser();
    analyser.fftSize = 1024;
    context.createMediaStreamSource(stream).connect(analyser);
    const samples = new Uint8Array(analyser.fftSize);
    const capture = new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 64_000 });
    recorder = capture;
    const chunks: Blob[] = [];
    const start = performance.now();
    let lastSpeech = 0;
    const stop = () => { if (capture.state === 'recording') capture.stop(); };
    const monitor = (now: number) => {
      analyser.getByteTimeDomainData(samples);
      let energy = 0;
      for (const sample of samples) energy += ((sample - 128) / 128) ** 2;
      const level = Math.sqrt(energy / samples.length);
      onLevel(Math.min(1, level * 8));
      if (level > 0.022) lastSpeech = now;
      if ((lastSpeech && now - lastSpeech >= 1400) || now - start >= 30_000) stop();
      else frame = requestAnimationFrame(monitor);
    };
    return await new Promise<Blob>((resolve, reject) => {
      capture.ondataavailable = ({ data }) => { if (data.size) chunks.push(data); };
      capture.onerror = () => reject(new Error('Recording stopped. Check your microphone.'));
      capture.onstop = () => {
        if (!lastSpeech && !signal.aborted) reject(new Error('No speech detected. Try again.'));
        else resolve(new Blob(chunks, { type: mimeType }));
      };
      capture.start();
      signal.addEventListener('abort', release, { once: true });
      onStop(stop);
      frame = requestAnimationFrame(monitor);
    });
  } finally {
    signal.removeEventListener('abort', release);
    release();
  }
}

export async function transcribeVoice(audio: Blob, signal: AbortSignal) {
  const body = new FormData();
  body.set('audio', audio);
  const response = await fetch('/api/voice/stt', { method: 'POST', body, signal });
  if (!response.ok) throw new Error('Couldn’t transcribe the recording. Try again or type in chat.');
  const { text } = await response.json() as { text: string };
  return text;
}

async function playAudio(blob: Blob, signal: AbortSignal) {
  const url = URL.createObjectURL(blob);
  const audio = new Audio(url);
  const stop = () => audio.pause();
  try {
    signal.addEventListener('abort', stop, { once: true });
    await new Promise<void>((resolve, reject) => {
      audio.onended = audio.onpause = () => resolve();
      audio.onerror = () => reject(new Error('Playback failed.'));
      void audio.play().catch(reject);
    });
  } finally {
    signal.removeEventListener('abort', stop);
    URL.revokeObjectURL(url);
  }
}

export async function speakLive(reply: string, signal: AbortSignal) {
  const text = spokenText(reply);
  if (!text) return;
  try {
    if (text.length <= 200) {
      const response = await fetch('/api/voice/tts', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }), signal,
      });
      if (response.ok) {
        const blob = await response.blob();
        signal.throwIfAborted();
        return await playAudio(blob, signal);
      }
    }
  } catch {
    if (signal.aborted) return;
  }
  if (signal.aborted || !window.speechSynthesis) return;
  const speech = new SpeechSynthesisUtterance(text);
  speech.lang = 'en-IN';
  window.speechSynthesis.cancel();
  let stop: () => void = () => {};
  try {
    await new Promise<void>(resolve => {
      speech.onend = speech.onerror = () => resolve();
      stop = () => { window.speechSynthesis.cancel(); resolve(); };
      signal.addEventListener('abort', stop, { once: true });
      window.speechSynthesis.speak(speech);
    });
  } finally {
    signal.removeEventListener('abort', stop);
  }
}
