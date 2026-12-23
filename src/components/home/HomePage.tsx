'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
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

export default function HomePage() {
  const router = useRouter();
  const [demoBusy, setDemoBusy] = useState(false);
  const [demoError, setDemoError] = useState('');
  async function startDemo() {
    if (demoBusy) return;
    setDemoBusy(true);
    setDemoError('');
    try {
      const response = await fetch('/api/demo', { method: 'POST' });
      if (!response.ok) {
        setDemoError(response.status === 429 ? 'Too many demo requests. Please try again shortly.' : 'Demo is unavailable. Please try again.');
        return;
      }
      const result = await response.json() as { redirectTo?: string };
      if (result.redirectTo !== '/chat') throw new Error('Invalid demo response');
      router.push(result.redirectTo);
    } catch { setDemoError('Connection interrupted. Please try again.'); }
    finally { setDemoBusy(false); }
  }
  const [session, setSession] = useState<keyof typeof sessionLabels>('loading');
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/profile', { cache: 'no-store', signal: controller.signal })
      .then((response) => setSession(response.ok ? 'signed-in' : response.status === 401 ? 'signed-out' : 'error'))
      .catch(() => { if (!controller.signal.aborted) setSession('error'); });
    return () => controller.abort();
  }, []);

  return (
    <div className={styles.home}>
      <div className={styles.container}>
        <section className={styles.hero} aria-labelledby="welcome-title">
          <div className={styles.intro}>
            <h1 id="welcome-title">Dinner sorted. Your rules respected.</h1>
            <p className={styles.lead}>Every dish is checked against your diet, allergens, and budget cap before an order is ever staged.</p>
            <div className={styles.promptBar}>
              <span>Spicy veg under <span className="tabular-nums">₹300</span>, no peanuts</span>
              <Link className={styles.primary} href="/chat">Ask Genie</Link>
            </div>
            <Link className={styles.quietLink} href="/restaurants">Browse restaurants <span aria-hidden="true">→</span></Link>
            <button type="button" className={styles.primary} disabled={demoBusy} onClick={() => void startDemo()}>
              {demoBusy ? 'Starting demo…' : 'Try the demo'}
            </button>
            {demoError && <p role="alert">{demoError}</p>}
          </div>
          <GuardrailSandbox />
        </section>
        <OrderWalkthrough />
      </div>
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
    </div>
  );
}
