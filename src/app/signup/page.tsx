'use client';

import Link from 'next/link';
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
    <section className="form-layout">
      <div className="form-intro"><p className="eyebrow">Come on in</p><h1>A little more you.<br />A lot more delicious.</h1><p className="lead">Create your account, then tell us what belongs on your table.</p><p className="form-note">Start with the basics. You can add your city, dietary preferences and everyday budget next.</p></div>
      <div className="form-panel"><h2>Create an account</h2><form onSubmit={submit} aria-busy={busy}>
        <div className="field"><label htmlFor="email">Email address</label><input id="email" name="email" type="email" autoComplete="email" required disabled={busy} placeholder="you@example.com" /></div>
        <div className="field"><label htmlFor="password">Password</label><input id="password" name="password" type="password" autoComplete="new-password" minLength={8} maxLength={128} aria-describedby="password-hint" required disabled={busy} /><p className="hint" id="password-hint">Use 8–128 characters.</p></div>
        <p className="notice error" role="alert">{error}</p><p className="notice" role="status">{status}</p>
        <button className="button full-width" type="submit" disabled={busy}>{busy ? 'Creating account…' : 'Create account'} <span aria-hidden="true">↗</span></button>
      </form><p className="form-switch">Already have an account? <Link href="/login">Log in</Link></p></div>
    </section>
  );
}
