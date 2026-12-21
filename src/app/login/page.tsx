'use client';

import Link from 'next/link';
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
    <section className="form-layout">
      <div className="form-intro"><p className="eyebrow">Welcome back</p><h1>Your taste.<br />Right where you left it.</h1><p className="lead">Log in to pick up your profile and make yourself at home.</p><p className="form-note">A new city, a different budget, or just a change of taste. Your profile can change with you.</p></div>
      <div className="form-panel"><h2>Log in</h2><form onSubmit={submit} aria-busy={busy}>
        <div className="field"><label htmlFor="email">Email address</label><input id="email" name="email" type="email" autoComplete="email" required disabled={busy} placeholder="you@example.com" /></div>
        <div className="field"><label htmlFor="password">Password</label><input id="password" name="password" type="password" autoComplete="current-password" maxLength={128} required disabled={busy} /></div>
        <p className="notice error" role="alert">{error}</p><p className="notice" role="status">{status}</p>
        <button className="button full-width" type="submit" disabled={busy}>{busy ? 'Logging in…' : 'Log in'} <span aria-hidden="true">↗</span></button>
      </form><p className="form-switch">New here? <Link href="/signup">Create an account</Link></p></div>
    </section>
  );
}
