'use client';

import styles from './ThemeToggle.module.css';

function toggleTheme() {
  const root = document.documentElement;
  const theme = root.dataset.theme === 'light' ? 'dark' : 'light';
  root.dataset.theme = theme;

  try {
    localStorage.setItem('twiggy-theme', theme);
  } catch {
    // The current page can still switch themes when storage is unavailable.
  }
}

export function ThemeToggle({ inAccount = false }: { inAccount?: boolean }) {
  return (
    <button type="button" className={inAccount ? styles.row : styles.toggle} onClick={toggleTheme}
      aria-label={inAccount ? undefined : 'Switch color theme'}>
      <svg className={styles.sun} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
        <circle cx="12" cy="12" r="4" />
        <path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5" />
      </svg>
      <svg className={styles.moon} width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" aria-hidden="true">
        <path d="M21 13a9 9 0 0 1-10-10 9 9 0 1 0 10 10Z" />
      </svg>
      {inAccount && <>
        <span className={styles.sun}>Switch to Light mode</span>
        <span className={styles.moon}>Switch to Dark mode</span>
      </>}
    </button>
  );
}
