'use client';

import AuthShell from '@/components/account/AuthShell';
import DemoButton from '@/components/account/DemoButton';
import FoodSilhouettesBackground from '@/components/FoodSilhouettesBackground';
import styles from '@/components/account/account.module.css';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { FormEvent } from 'react';

export default function LoginPage() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true); setError(''); setStatus('Logging in…');
    try {
      const response = await fetch('/api/auth/login', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: form.get('email'), password: form.get('password') }),
      });
      if (!response.ok) {
        setError(response.status === 401 ? 'Invalid email or password. Please try again.' : response.status === 400 ? 'Check your email and password and try again.' : 'We couldn’t log you in. Please try again.');
        setStatus(''); setBusy(false); return;
      }
      setStatus('Logged in. Opening your profile…');
      router.replace('/profile'); router.refresh();
    } catch {
      setError('Couldn’t connect. Check your connection and try again.'); setStatus(''); setBusy(false);
    }
  }
  return (
    <AuthShell mode="login" background={<FoodSilhouettesBackground />}>
      <form className={styles.authForm} onSubmit={submit} aria-busy={busy}>
        <div className={styles.field}>
          <label htmlFor="email">Email address</label>
          <input className="tabular-nums" id="email" name="email" type="email" autoComplete="email" required disabled={busy} placeholder="you@example.com" />
        </div>
        <div className={styles.field}>
          <label htmlFor="password">Password</label>
          <input id="password" name="password" type="password" autoComplete="current-password" maxLength={128} required disabled={busy} />
        </div>
        {error && <p className={styles.error} role="alert">{error}</p>}
        <p className={styles.feedback} role="status">{status}</p>
        <button className={styles.primary} type="submit" disabled={busy}>{busy ? 'Logging in…' : 'Sign in'}</button>
      </form>
      <div className={styles.authDemo}>
        <span>or</span>
        <DemoButton className={styles.secondary} errorClassName={styles.error} disabled={busy} />
      </div>
    </AuthShell>
  );
}
