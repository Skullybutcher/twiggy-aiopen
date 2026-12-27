'use client';

import { useEffect, useState } from 'react';
import styles from './ThemeToggle.module.css';

export function ThemeToggle({ inAccount = false }: { inAccount?: boolean }) {
  const [dark, setDark] = useState(true);
  useEffect(() => {
    setDark(document.documentElement.dataset.theme !== 'light');
  }, []);

  function toggleTheme() {
    const root = document.documentElement;
    const theme = root.dataset.theme === 'light' ? 'dark' : 'light';
    root.dataset.theme = theme;
    setDark(theme === 'dark');

    try {
      localStorage.setItem('twiggy-theme', theme);
    } catch {
      // The current page can still switch themes when storage is unavailable.
    }
  }

  return (
    <button type="button" className={inAccount ? styles.row : styles.toggle} onClick={toggleTheme}
      role={inAccount ? 'switch' : undefined} aria-checked={inAccount ? dark : undefined}
      aria-label={inAccount ? undefined : 'Switch color theme'}>
      {inAccount && 'Theme'}
      <span className={inAccount ? styles.track : undefined} aria-hidden="true">
        <span className={styles.thumb}>
          <svg className={styles.sun} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
            <circle cx="12" cy="12" r="4" />
            <path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5" />
          </svg>
          <svg className={styles.moon} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round">
            <path d="M21 13a9 9 0 0 1-10-10 9 9 0 1 0 10 10Z" />
          </svg>
        </span>
      </span>
    </button>
  );
}
