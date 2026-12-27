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

export function useChatVoice(setDraft: (text: string) => void) {
  const mic = useRef<Recognition | null>(null);
  const [supported, setSupported] = useState(false);
  const [listening, setListening] = useState(false);
  const [error, setError] = useState('');
  const [voiceReply, setVoiceReply] = useState(false);
  const replyEnabled = useRef(false);
  const [canSpeak, setCanSpeak] = useState(false);

  useEffect(() => {
    const browser = window as Window & {
      SpeechRecognition?: new () => Recognition;
      webkitSpeechRecognition?: new () => Recognition;
    };
    const Recognizer = browser.SpeechRecognition || browser.webkitSpeechRecognition;
    setCanSpeak(!!window.speechSynthesis && typeof SpeechSynthesisUtterance !== 'undefined');
    if (Recognizer) {
      const recognition = new Recognizer();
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
        setError(error === 'not-allowed' || error === 'service-not-allowed'
          ? 'Allow microphone access in your browser to use voice input.'
          : error === 'no-speech' ? 'No speech detected. Try again.' : 'Voice input unavailable. Try typing instead.');
      };
      recognition.onend = () => setListening(false);
      mic.current = recognition;
      setSupported(true);
    }
    return () => {
      window.speechSynthesis?.cancel();
      if (mic.current) {
        mic.current.onresult = mic.current.onerror = mic.current.onend = null;
        mic.current.abort();
        mic.current = null;
      }
    };
  }, [setDraft]);

  function toggleMic() {
    if (!mic.current) return;
    setError('');
    if (listening) {
      mic.current.stop();
      return;
    }
    window.speechSynthesis?.cancel();
    try {
      mic.current.start();
      setListening(true);
    } catch {
      setError('Couldn’t start the microphone. Try again.');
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
