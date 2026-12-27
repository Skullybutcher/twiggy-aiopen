'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

export default function DemoButton({ className, errorClassName, disabled }: {
  className: string;
  errorClassName?: string;
  disabled?: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function startDemo() {
    if (busy || disabled) return;
    setBusy(true);
    setError('');
    try {
      const response = await fetch('/api/demo', { method: 'POST' });
      if (!response.ok) {
        setError(response.status === 429 ? 'Too many demo requests. Please try again shortly.' : 'Demo is unavailable. Please try again.');
        setBusy(false);
        return;
      }
      const result = await response.json() as { redirectTo?: string };
      if (result.redirectTo !== '/chat') throw new Error('Invalid demo response');
      // A new demo account cannot reuse the previous user's chat session.
      try {
        sessionStorage.removeItem('twiggy.genie.session');
      } catch {
        // Storage may be disabled. The clean URL still starts a new chat.
      }
      router.push(result.redirectTo);
      router.refresh();
    } catch {
      setError('Couldn’t start the demo. Check your connection and try again.');
      setBusy(false);
    }
  }

  return (
    <>
      <button type="button" className={className} disabled={busy || disabled} onClick={() => void startDemo()}>
        {busy ? 'Starting demo…' : 'Try the demo'}
      </button>
      {error && <p className={errorClassName} role="alert">{error}</p>}
    </>
  );
}
