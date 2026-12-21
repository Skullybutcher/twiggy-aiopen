'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';

export default function HomePage() {
  const [session, setSession] = useState<'loading' | 'signed-in' | 'signed-out' | 'error'>('loading');
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/profile', { cache: 'no-store', signal: controller.signal })
      .then((response) => setSession(response.ok ? 'signed-in' : response.status === 401 ? 'signed-out' : 'error'))
      .catch(() => { if (!controller.signal.aborted) setSession('error'); });
    return () => controller.abort();
  }, []);
  return (
    <>
      <section className="hero" aria-labelledby="welcome-title">
        <div>
          <p className="eyebrow">A little more your taste</p>
          <h1 id="welcome-title">Good food.<br />Your kind of <em>good.</em></h1>
          <p className="lead">Your city, your preferences, your appetite. Give Genie a place to start with a profile that feels like you.</p>
          <div className="actions"><Link className="button" href={session === 'signed-in' ? '/profile' : '/signup'}>{session === 'signed-in' ? 'Open my profile' : 'Create your profile'} <span aria-hidden="true">↗</span></Link><Link href="/login">Already a member? Log in</Link></div>
          <p className="session-status" role="status">{session === 'loading' ? 'Checking your session…' : session === 'signed-in' ? 'You’re signed in. Your profile is ready to edit.' : session === 'signed-out' ? 'You’re browsing as a guest.' : 'Session check unavailable. You can try logging in.'}</p>
        </div>
        <div className="plate-card"><div className="plate" aria-hidden="true"><span>t.</span></div><p className="eyebrow">Make yourself at home</p><h2>A good place to start.</h2><p>Set your diet, allergens and everyday budget. Keep your preferences in one place.</p></div>
      </section>
      <section className="steps" aria-label="Get started">
        <div><span className="step-number">01 / YOUR ACCOUNT</span><h2>A seat at the table</h2><p>Sign up with your email and a password.</p></div>
        <div><span className="step-number">02 / YOUR PREFERENCES</span><h2>Tell us your taste</h2><p>Choose your city, diet, allergens and budget.</p></div>
        <div><span className="step-number">03 / YOUR PROFILE</span><h2>Room for change</h2><p>Come back and update your preferences whenever you need.</p></div>
      </section>
    </>
  );
}
