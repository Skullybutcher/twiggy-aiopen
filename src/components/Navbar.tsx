'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import { TwiggyMark } from '@/components/brand/TwiggyMark';
import { ThemeToggle } from '@/components/ThemeToggle';
import styles from './Navbar.module.css';

const links = [
  { href: '/chat', label: 'Chat' },
  { href: '/restaurants', label: 'Restaurants' },
  { href: '/orders', label: 'Orders' },
  { href: '/profile', label: 'Profile' },
  { href: '/tokens', label: 'Tokens' },
];

const dietLabels = {
  veg: 'Veg',
  jain: 'Jain',
  eggetarian: 'Eggetarian',
  nonveg: 'Non-veg',
};

type NavProfile = {
  city: string | null;
  diet: keyof typeof dietLabels;
  allergens: string[];
};

export function Navbar() {
  const pathname = usePathname();
  const [profile, setProfile] = useState<NavProfile | null>(null);

  useEffect(() => {
    let request: AbortController | undefined;

    async function refreshProfile() {
      request?.abort();
      const controller = new AbortController();
      request = controller;

      try {
        const response = await fetch('/api/profile', { cache: 'no-store', signal: controller.signal });
        const nextProfile: NavProfile | null = response.ok ? await response.json() : null;
        if (!controller.signal.aborted) setProfile(nextProfile);
      } catch {
        if (!controller.signal.aborted) setProfile(null);
      }
    }

    void refreshProfile();
    window.addEventListener('focus', refreshProfile);
    return () => {
      request?.abort();
      window.removeEventListener('focus', refreshProfile);
    };
  }, [pathname]);

  const exclusions = profile?.allergens.map((allergen) => allergen.replaceAll('_', ' ')).join(', ');
  const safetySummary = profile
    ? [profile.city, dietLabels[profile.diet], exclusions && `Avoid: ${exclusions}`].filter(Boolean).join(' · ')
    : '';

  return (
    <header className={styles.header}>
      <div className={styles.inner}>
        <Link className={styles.brand} href="/" aria-label="Twiggy home">
          <TwiggyMark size={22} decorative style={{ color: 'var(--primary)' }} />
          Twiggy
        </Link>
        <nav className={styles.nav} aria-label="Main navigation">
          {links.map(({ href, label }) => {
            const active = pathname === href || pathname?.startsWith(`${href}/`);
            return (
              <Link key={href} href={href} aria-current={active ? (pathname === href ? 'page' : 'location') : undefined}>
                {label}
              </Link>
            );
          })}
        </nav>
        <div className={styles.utilities}>
          {safetySummary && (
            <span className={`${styles.safety} tabular-nums`} title={safetySummary}>
              {profile?.city && (
                <svg className={styles.safetyIcon} width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.25" aria-hidden="true">
                  <path d="M12.25 6.25c0 3.1-4.25 6.75-4.25 6.75S3.75 9.35 3.75 6.25a4.25 4.25 0 1 1 8.5 0Z" />
                  <circle cx="8" cy="6.25" r="1.25" />
                </svg>
              )}
              <span className={styles.safetyText}>{safetySummary}</span>
            </span>
          )}
          <div className={styles.controls}>
            <ThemeToggle />
            {profile ? (
              <Link href="/profile">Account</Link>
            ) : (
              <>
                <Link href="/login">Log in</Link>
                <Link href="/signup">Sign up</Link>
              </>
            )}
          </div>
        </div>
      </div>
    </header>
  );
}
