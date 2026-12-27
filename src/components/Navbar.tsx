'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useId, useRef, useState } from 'react';
import { TwiggyMark } from '@/components/brand/TwiggyMark';
import { ThemeToggle } from '@/components/ThemeToggle';
import styles from './Navbar.module.css';

const links = [
  { href: '/chat', label: 'Chat' },
  { href: '/restaurants', label: 'Restaurants' },
  { href: '/orders', label: 'Orders' },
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
  defaultBudget: number | null;
};

function displayName(email: string): string {
  if (/^demo_[0-9a-f-]{36}@twiggy\.local$/i.test(email)) return 'Demo account';
  const localPart = email.slice(0, email.lastIndexOf('@')).split('+')[0];
  const words = localPart.replace(/[._-]+/g, ' ').trim();
  return words.replace(/(^|\s)\p{L}/gu, (letter) => letter.toUpperCase()) || 'Twiggy account';
}

export function Navbar({ email }: { email: string | null }) {
  const pathname = usePathname();
  const router = useRouter();
  const [profile, setProfile] = useState<NavProfile | null>(null);
  const [signedOut, setSignedOut] = useState(false);
  const [panel, setPanel] = useState<'account' | 'guardrails'>();
  const [loggingOut, setLoggingOut] = useState(false);
  const [logoutError, setLogoutError] = useState('');
  const account = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const guardrails = useRef<HTMLDivElement>(null);
  const guardTrigger = useRef<HTMLButtonElement>(null);
  const guardId = useId();
  const accountEmail = signedOut ? null : email;
  const open = Boolean(accountEmail) && panel === 'account';
  const guardOpen = Boolean(accountEmail && profile) && panel === 'guardrails';
  const name = accountEmail ? displayName(accountEmail) : '';
  const initials = name.split(/\s+/).slice(0, 2).map((word) => [...word][0]).join('').toUpperCase();

  useEffect(() => {
    setPanel(undefined);
    setLogoutError('');
  }, [pathname]);

  useEffect(() => {
    if (!open && !guardOpen) return;
    const container = open ? account : guardrails;
    const button = open ? trigger : guardTrigger;
    function dismissOutside(event: PointerEvent) {
      if (event.target instanceof Node && !container.current?.contains(event.target)) setPanel(undefined);
    }
    function dismissOnEscape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      setPanel(undefined);
      button.current?.focus();
    }
    document.addEventListener('pointerdown', dismissOutside);
    document.addEventListener('keydown', dismissOnEscape);
    return () => {
      document.removeEventListener('pointerdown', dismissOutside);
      document.removeEventListener('keydown', dismissOnEscape);
    };
  }, [open, guardOpen]);

  async function logOut() {
    if (loggingOut) return;
    setLoggingOut(true);
    setLogoutError('');
    try {
      const response = await fetch('/api/auth/logout', { method: 'POST' });
      if (!response.ok) throw new Error('Logout failed');
      setSignedOut(true);
      setPanel(undefined);
      router.replace('/');
      router.refresh();
    } catch {
      setLogoutError('Couldn’t log out. Please try again.');
    } finally {
      setLoggingOut(false);
    }
  }

  useEffect(() => {
    if (!accountEmail) return;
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
  }, [accountEmail, pathname]);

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
          {accountEmail && profile && (
            <div className={styles.context}>
              <Link href="/profile" className={styles.chip} onClick={() => setPanel(undefined)}>
                <svg width="20" height="20" viewBox="0 0 16 16" fill="none" stroke="var(--primary)" strokeWidth="1.25" aria-hidden="true">
                  <path d="M12.25 6.25c0 3.1-4.25 6.75-4.25 6.75S3.75 9.35 3.75 6.25a4.25 4.25 0 1 1 8.5 0Z" />
                  <circle cx="8" cy="6.25" r="1.25" />
                </svg>
                {profile.city ?? 'Set city'}
              </Link>
              <div ref={guardrails} className={styles.guardrails}>
                <button type="button" ref={guardTrigger} className={styles.chip} aria-expanded={guardOpen}
                  aria-label={`Active guardrails, ${dietLabels[profile.diet]}, ${profile.allergens.length} allergen${profile.allergens.length === 1 ? '' : 's'}`}
                  aria-controls={guardId} onClick={() => setPanel(guardOpen ? undefined : 'guardrails')}>
                  <span className={styles.dot} data-diet={profile.diet} aria-hidden="true" />
                  {profile.allergens.length > 0 && <span className={styles.count}>
                    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" aria-hidden="true">
                      <path d="M12 2 3 6v6c0 5 5 8 9 10 4-2 9-5 9-10V6z" />
                      <path d="m8.5 12 2.5 2.5 4.5-5" />
                    </svg>
                    {profile.allergens.length}
                  </span>}
                </button>
                <section id={guardId} hidden={!guardOpen} className={styles.guardPanel} aria-label="Active guardrails">
                  <div className={styles.guardHeading}>
                    <strong>Active guardrails</strong>
                    <Link href="/profile" onClick={() => setPanel(undefined)}>Edit</Link>
                  </div>
                  <dl>
                    <dt>City</dt><dd>{profile.city ?? 'Not set'}</dd>
                    <dt>Diet</dt><dd>{dietLabels[profile.diet]}</dd>
                    {profile.defaultBudget != null && <><dt>Budget cap</dt><dd>₹{profile.defaultBudget}</dd></>}
                    <dt>Avoiding</dt>
                    <dd className={styles.allergens}>
                      {profile.allergens.length ? profile.allergens.map(name => (
                        <span key={name}>{name.replaceAll('_', ' ')}</span>
                      )) : 'No allergens set'}
                    </dd>
                  </dl>
                </section>
              </div>
            </div>
          )}
          <div className={styles.controls}>
            {accountEmail ? (
              <div className={styles.account} ref={account}>
                <button type="button" className={styles.avatar} ref={trigger} aria-label="Account"
                  aria-expanded={open} aria-controls={panelId} onClick={() => setPanel(open ? undefined : 'account')}>
                  <span aria-hidden="true">{initials}</span>
                </button>
                <div id={panelId} className={styles.accountPanel} hidden={!open}>
                  <div className={styles.identity}>
                    <strong>{name}</strong>
                    <span>{accountEmail}</span>
                  </div>
                  <Link href="/profile" onClick={() => setPanel(undefined)}>View Profile</Link>
                  <ThemeToggle inAccount />
                  <button type="button" disabled={loggingOut} onClick={() => void logOut()}>
                    {loggingOut ? 'Logging out…' : 'Log out'}
                  </button>
                  {logoutError && <p className={styles.logoutError} role="alert">{logoutError}</p>}
                </div>
              </div>
            ) : (
              <>
                <ThemeToggle />
                <Link href="/login" className={styles.login}>Log in</Link>
              </>
            )}
          </div>
        </div>
      </div>
    </header>
  );
}
