'use client';

import AuthShell from '@/components/account/AuthShell';
import styles from '@/components/account/account.module.css';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { FormEvent } from 'react';

export default function SignupPage() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true); setError(''); setStatus('Creating your account…');
    try {
      const response = await fetch('/api/auth/signup', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: form.get('email'), password: form.get('password') }),
      });
      if (!response.ok) {
        setError(response.status === 409 ? 'This email is already registered. Try logging in.' : response.status === 400 ? 'Enter a valid email and a password between 8 and 128 characters.' : 'We couldn’t create your account. Please try again.');
        setStatus(''); setBusy(false); return;
      }
      setStatus('Account created. Opening your profile…');
      router.replace('/profile'); router.refresh();
    } catch {
      setError('Couldn’t connect. Check your connection and try again.'); setStatus(''); setBusy(false);
    }
  }
  return (
    <AuthShell mode="signup">
      <form className={styles.authForm} onSubmit={submit} aria-busy={busy}>
        <div className={styles.field}>
          <label htmlFor="email">Email address</label>
          <input className="tabular-nums" id="email" name="email" type="email" autoComplete="email" required disabled={busy} placeholder="you@example.com" />
        </div>
        <div className={styles.field}>
          <label htmlFor="password">Password</label>
          <input id="password" name="password" type="password" autoComplete="new-password" minLength={8} maxLength={128}
            aria-describedby="password-hint" required disabled={busy} />
          <p className={styles.meta} id="password-hint">Use 8–128 characters.</p>
        </div>
        {error && <p className={styles.error} role="alert">{error}</p>}
        <p className={styles.feedback} role="status">{status}</p>
        <button className={styles.primary} type="submit" disabled={busy}>{busy ? 'Creating your account…' : 'Create account'}</button>
      </form>
    </AuthShell>
  );
}
