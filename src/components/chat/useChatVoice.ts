import { useEffect, useRef, useState } from 'react';

interface Recognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

function getSpeechRecognition() {
  const browser = window as Window & {
    SpeechRecognition?: new () => Recognition;
    webkitSpeechRecognition?: new () => Recognition;
  };
  return browser.SpeechRecognition || browser.webkitSpeechRecognition;
}

function speechError(code: string) {
  switch (code) {
    case 'NotAllowedError':
    case 'not-allowed': return 'Microphone permission denied. Allow mic access in browser settings.';
    case 'service-not-allowed':
    case 'network': return 'Browser speech service blocked or offline (try Chrome or Edge).';
    case 'NotFoundError':
    case 'audio-capture': return 'No microphone detected.';
    case 'no-speech': return "Didn't catch that — tap the mic and try again.";
    case 'InvalidStateError': return 'Microphone is busy. Tap the mic to try again.';
    default: return "Voice input isn't supported in this browser.";
  }
}

export function useChatVoice(setDraft: (text: string) => void) {
  const mic = useRef<Recognition | null>(null);
  const [supported, setSupported] = useState(false);
  const [listening, setListening] = useState(false);
  const [error, setError] = useState('');
  const [voiceReply, setVoiceReply] = useState(false);
  const replyEnabled = useRef(false);
  const [canSpeak, setCanSpeak] = useState(false);

  function discardMic() {
    const stale = mic.current;
    if (!stale) return;
    mic.current = null;
    stale.onresult = stale.onerror = stale.onend = null;
    stale.abort();
  }

  useEffect(() => {
    setSupported(!!getSpeechRecognition());
    setCanSpeak(!!window.speechSynthesis && typeof SpeechSynthesisUtterance !== 'undefined');
    return () => {
      window.speechSynthesis?.cancel();
      discardMic();
    };
  }, []);

  function toggleMic() {
    setError('');
    if (listening) {
      mic.current?.stop();
      return;
    }
    window.speechSynthesis?.cancel();
    try {
      discardMic();
      const SpeechRecognitionCtor = getSpeechRecognition();
      if (!SpeechRecognitionCtor) {
        setError(speechError('unsupported'));
        return;
      }
      const recognition = new SpeechRecognitionCtor();
      recognition.lang = 'en-IN';
      recognition.interimResults = true;
      recognition.continuous = false;
      recognition.onresult = ({ results }) => {
        const text = Array.from(results, result => result[0].transcript).join(' ').trim();
        setDraft(text.slice(0, 2000));
      };
      recognition.onerror = ({ error }) => {
        setListening(false);
        if (error === 'aborted') return;
        setError(speechError(error));
      };
      recognition.onend = () => {
        mic.current = null;
        setListening(false);
      };
      mic.current = recognition;
      recognition.start();
      setListening(true);
    } catch (cause) {
      setListening(false);
      setError(speechError(cause instanceof Error ? cause.name : 'unsupported'));
    }
  }

  function toggleReply() {
    replyEnabled.current = !replyEnabled.current;
    if (!replyEnabled.current) window.speechSynthesis.cancel();
    setVoiceReply(replyEnabled.current);
  }

  function speak(text: string) {
    if (!replyEnabled.current || !canSpeak) return;
    const spoken = text.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/₹/g, ' rupees ')
      .replace(/[^\p{L}\p{M}\p{N}\s.,!?'-]/gu, ' ').replace(/\s+/g, ' ').trim();
    if (!spoken) return;
    const utterance = new SpeechSynthesisUtterance(spoken);
    utterance.lang = 'en-IN';
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(utterance);
  }

  return { supported, listening, error, voiceReply, canSpeak, toggleMic, toggleReply, speak };
}
