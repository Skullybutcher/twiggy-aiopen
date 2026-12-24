import Link from 'next/link';
import type { ReactNode } from 'react';
import { ThemeToggle } from '@/components/ThemeToggle';
import { TwiggyMark } from '@/components/brand/TwiggyMark';
import styles from './account.module.css';

export default function AuthShell({ mode, background, children }: {
  mode: 'login' | 'signup';
  background?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className={styles.authPage} aria-labelledby="auth-title">
      {background}
      <header className={styles.authBar}>
        <Link className={styles.quietLink} href="/">← Back to Twiggy</Link>
        <ThemeToggle />
      </header>
      <div className={styles.authContent}>
        <div className={`${styles.card} ${styles.authCard}`}>
          <p className={styles.brand}><TwiggyMark size={22} decorative />Twiggy</p>
          <h1 className={styles.srOnly} id="auth-title">{mode === 'login' ? 'Sign in' : 'Create account'}</h1>
          <nav className={styles.authTabs} aria-label="Account access">
            <Link href="/login" aria-current={mode === 'login' ? 'page' : undefined}>Sign in</Link>
            <Link href="/signup" aria-current={mode === 'signup' ? 'page' : undefined}>Create account</Link>
          </nav>
          {children}
          <p className={`${styles.authNote} tabular-nums`}>Your dietary rules and allergen exclusions apply in Chat and through /mcp.</p>
        </div>
      </div>
    </section>
  );
}
