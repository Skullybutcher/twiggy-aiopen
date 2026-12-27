'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import DemoButton from '@/components/account/DemoButton';
import ScrollReveal from '@/components/ScrollReveal';
import GuardrailSandbox from './GuardrailSandbox';
import OrderWalkthrough from './OrderWalkthrough';
import styles from './home.module.css';

const cities = ['Bengaluru', 'Hyderabad', 'Mumbai', 'Delhi', 'Chennai', 'Pune'];
const sessionLabels = {
  loading: 'Checking your session…',
  'signed-in': 'You’re signed in. Your profile is ready to edit.',
  'signed-out': 'You’re browsing as a guest.',
  error: 'Session check unavailable. You can try logging in.',
};

export default function HomePage({ heroBackground, beforeFooter }: { heroBackground: ReactNode; beforeFooter: ReactNode }) {
  const [session, setSession] = useState<keyof typeof sessionLabels>('loading');
  useEffect(() => {
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    function slowPageScroll(event: WheelEvent) {
      if (motion.matches || event.defaultPrevented || !event.cancelable || event.ctrlKey || event.metaKey || event.shiftKey ||
          Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
      // Let controls and independently scrolling setup panels consume their own wheel events.
      for (const target of event.composedPath()) {
        if (!(target instanceof Element) || target === document.body || target === document.documentElement) continue;
        if (target.matches('input, textarea, select, [role="dialog"]')) return;
        if (target.scrollHeight > target.clientHeight && /auto|scroll/.test(getComputedStyle(target).overflowY)) return;
      }
      const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16
        : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? window.innerHeight : 1;
      event.preventDefault();
      window.scrollBy({ top: event.deltaY * unit * 0.6, behavior: 'instant' });
    }
    window.addEventListener('wheel', slowPageScroll, { passive: false });
    return () => window.removeEventListener('wheel', slowPageScroll);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/profile', { cache: 'no-store', signal: controller.signal })
      .then((response) => setSession(response.ok ? 'signed-in' : response.status === 401 ? 'signed-out' : 'error'))
      .catch(() => { if (!controller.signal.aborted) setSession('error'); });
    return () => controller.abort();
  }, []);

  return (
    <div className={styles.home}>
      <section className={styles.hero} aria-labelledby="welcome-title">
        {heroBackground}
        <div className={`${styles.container} ${styles.heroContent}`}>
          <div className={styles.intro}>
            <h1 id="welcome-title">Dinner sorted. Your rules respected.</h1>
            <p className={styles.lead}>Every dish is checked against your diet, allergens, and budget cap before an order is ever staged.</p>
            <div className={styles.promptBar}>
              <span>Spicy veg under <span className="tabular-nums">₹300</span>, no peanuts</span>
              <Link className={styles.primary} href="/chat">Ask Genie</Link>
            </div>
            <Link className={styles.quietLink} href="/restaurants">Browse restaurants <span aria-hidden="true">→</span></Link>
            <DemoButton className={styles.primary} />
          </div>
          <GuardrailSandbox />
        </div>
      </section>
      <div className={styles.container}>
        <OrderWalkthrough />
      </div>
      {beforeFooter}
      <ScrollReveal>
        <footer className={styles.footer}>
          <div className={styles.container}>
            <ul className={styles.cities} aria-label="Delivery cities">
              {cities.map((city) => <li key={city}>{city}</li>)}
            </ul>
            <Link className={`${styles.quietLink} tabular-nums`} href="/tokens">Connect Claude or Cursor via /mcp <span aria-hidden="true">→</span></Link>
            <div className={styles.account}>
              <span role="status">{sessionLabels[session]}</span>
              <Link className={styles.quietLink} href={session === 'signed-in' ? '/profile' : '/signup'}>
                {session === 'signed-in' ? 'Open my profile' : 'Create your profile'}
              </Link>
              <Link className={styles.quietLink} href="/login">Log in</Link>
            </div>
          </div>
        </footer>
      </ScrollReveal>
    </div>
  );
}
