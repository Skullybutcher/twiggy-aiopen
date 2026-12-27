'use client';

import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { ChatAction } from './chat/PreviewApprovalCard';
import { recordVoice, speakLive, transcribeVoice } from './liveVoiceAudio';
import { spokenApproval } from './liveConfirmation';
import styles from './LiveVoiceModal.module.css';

const labels = {
  idle: 'Paused', listening: 'Listening…', transcribing: 'Transcribing…',
  thinking: 'Thinking…', speaking: 'Genie is speaking…',
};
type Phase = keyof typeof labels;
type Props = {
  onClose: () => void;
  onTurn: (text: string, action?: ChatAction) => Promise<string>;
  cards: (onAction: (action: ChatAction) => void, busy: boolean) => ReactNode;
  busy: boolean;
};

export default function LiveVoiceModal({ onClose, onTurn, cards, busy }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const orb = useRef<HTMLDivElement>(null);
  const stop = useRef<(() => void) | null>(null);
  const active = useRef<AbortController | null>(null);
  const turn = useRef(onTurn);
  const [phase, setPhase] = useState<Phase>('idle');
  const [caption, setCaption] = useState('');
  const [reply, setReply] = useState('');
  const [error, setError] = useState('');
  const [ready, setReady] = useState(false);

  useEffect(() => { turn.current = onTurn; }, [onTurn]);

  function fail(cause: unknown) {
    setPhase('idle');
    setError(cause instanceof Error && cause.name === 'NotAllowedError'
      ? 'Allow microphone access in browser settings.'
      : cause instanceof Error ? cause.message : 'Voice stopped. Try again.');
  }

  async function respond(controller: AbortController, text: string, action?: ChatAction) {
    const { signal } = controller;
    setPhase('thinking');
    setCaption(text);
    setReply('');
    const answer = await turn.current(text, action);
    if (signal.aborted) return;
    if (!answer) throw new Error('Chat paused. Check the conversation before trying again.');
    setReply(answer);
    setPhase('speaking');
    await speakLive(answer, signal);
    if (!signal.aborted) setPhase('listening');
  }

  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    window.speechSynthesis?.cancel();
    setPhase('listening');
    return () => {
      active.current?.abort();
      element.close();
    };
  }, []);

  useEffect(() => {
    if (phase !== 'listening' || busy) return;
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    const { signal } = controller;
    setError('');
    setReady(false);
    void (async () => {
      const audio = await recordVoice(signal, level => {
        orb.current?.style.setProperty('--level', String(level));
      }, finish => { stop.current = finish; setReady(true); });
      if (signal.aborted) return;
      stop.current = null;
      orb.current?.style.removeProperty('--level');
      setPhase('transcribing');
      const text = await transcribeVoice(audio, signal);
      if (signal.aborted) return;
      if (!text || text.length > 2000) throw new Error('I didn’t catch that. Try a shorter request.');
      // The shared chat handler checks the active preview before submitting any action.
      await respond(controller, text, spokenApproval(text));
    })().catch(cause => { if (!signal.aborted) fail(cause); });
    return () => {
      if (stop.current && active.current === controller) {
        controller.abort();
        stop.current = null;
      }
    };
  }, [phase, busy]);

  function act(action: ChatAction) {
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    setError('');
    void respond(controller, action === 'reject' ? 'Cancel preview' : 'Confirm order', action)
      .catch(cause => { if (!controller.signal.aborted) fail(cause); });
  }

  function end() {
    active.current?.abort();
    onClose();
  }

  return (
    <dialog ref={dialog} className={styles.modal} aria-labelledby="live-title" onCancel={end}>
      <header>
        <h2 id="live-title">Live Voice Mode</h2>
        <button type="button" onClick={end}>End Live</button>
      </header>
      <div className={styles.center}>
        <div ref={orb} className={styles.orb} data-phase={phase} aria-hidden="true" />
        <span role="status">{labels[phase]}</span>
        {phase === 'listening' && <button type="button" disabled={!ready || busy} onClick={() => stop.current?.()}>Send now</button>}
        {phase === 'speaking' && <button type="button" onClick={() => {
          active.current?.abort();
          setPhase('listening');
        }}>Tap to interrupt</button>}
        {error && <p role="alert">{error}</p>}
        {phase === 'idle' && <button type="button" disabled={busy} onClick={() => setPhase('listening')}>Try again</button>}
      </div>
      <div className={styles.captions} aria-live="polite">
        {caption && <p><strong>You</strong> {caption}</p>}
        {reply && <p><strong>Genie</strong> {reply}</p>}
      </div>
      {cards(act, busy || phase === 'thinking' || phase === 'transcribing' || phase === 'speaking')}
    </dialog>
  );
}
