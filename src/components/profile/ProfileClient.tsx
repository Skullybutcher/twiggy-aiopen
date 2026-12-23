'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import styles from '@/components/account/account.module.css';

type Profile = { address: string | null; city: string | null; diet: string; allergens: string[]; defaultBudget: number };
type ProfileForm = { address: string; city: string; diet: string; allergens: string[]; customAllergens: string; budget: string };
const canonicalAllergens = [
  ['dairy', 'Dairy'], ['egg', 'Egg'], ['gluten', 'Gluten'], ['peanut', 'Peanut'],
  ['shellfish', 'Shellfish'], ['soy', 'Soy'], ['tree_nut', 'Tree nuts'],
] as const;
const knownAllergens = new Set<string>(canonicalAllergens.map(([value]) => value));
const diets = [['veg', 'Veg'], ['jain', 'Jain'], ['eggetarian', 'Eggetarian'], ['nonveg', 'Non-veg']] as const;
const cities = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'];
function formValues(profile: Profile): ProfileForm {
  return { address: profile.address ?? '', city: profile.city ?? '', diet: profile.diet, allergens: profile.allergens.filter((value) => knownAllergens.has(value)), customAllergens: profile.allergens.filter((value) => !knownAllergens.has(value)).join(', '), budget: String(profile.defaultBudget) };
}

export default function ProfileClient({ email }: { email: string }) {
  const router = useRouter();
  const [form, setForm] = useState<ProfileForm | null>(null);
  const [saved, setSaved] = useState<ProfileForm | null>(null);
  const [loading, setLoading] = useState(true);
  const [retry, setRetry] = useState(0);
  const [busy, setBusy] = useState<'save' | 'logout' | null>(null);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      setLoading(true); setError('');
      try {
        const response = await fetch('/api/profile', { cache: 'no-store', signal: controller.signal });
        if (response.status === 401) { router.replace('/login'); return; }
        if (!response.ok) throw new Error('Profile unavailable');
        const profile: Profile = await response.json();
        if (!controller.signal.aborted) {
          const values = formValues(profile);
          setSaved(values); setForm(values); setLoading(false);
        }
      } catch {
        if (!controller.signal.aborted) { setError('We couldn’t load your profile. Please try again.'); setLoading(false); }
      }
    }
    void load();
    return () => controller.abort();
  }, [retry, router]);
  function change<Key extends keyof ProfileForm>(field: Key, value: ProfileForm[Key]) {
    setForm((current) => current ? { ...current, [field]: value } : null);
    setStatus(''); setError('');
  }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!form || busy) return;
    setBusy('save'); setError(''); setStatus('Saving your preferences…');
    try {
      const response = await fetch('/api/profile', {
        method: 'PATCH', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ address: form.address, city: form.city || undefined, diet: form.diet, allergens: [...form.allergens, ...form.customAllergens.split(',').map((value) => value.trim()).filter(Boolean)], default_budget: Number(form.budget) }),
      });
      if (response.status === 401) { router.replace('/login'); return; }
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        setError(response.status === 400 ? 'Check your profile details. Budget must be a whole amount between ₹50 and ₹50,000.' : typeof body?.error === 'string' ? body.error : 'We couldn’t save your profile. Please try again.');
        setStatus(''); return;
      }
      const values = formValues(await response.json());
      setSaved(values); setForm(values); setStatus('Profile saved. You’re all set.');
    } catch {
      setError('Couldn’t confirm the save. Reload to check your profile.'); setStatus('');
    } finally { setBusy(null); }
  }
  async function logout() {
    setBusy('logout'); setError(''); setStatus('Logging out…');
    try {
      const response = await fetch('/api/auth/logout', { method: 'POST' });
      if (!response.ok) { setError('We couldn’t log you out. Please try again.'); setStatus(''); setBusy(null); return; }
      setStatus('Logged out. Opening the login page…'); router.replace('/login'); router.refresh();
    } catch { setError('Couldn’t connect. Please try logging out again.'); setStatus(''); setBusy(null); }
  }
  const dietLabel = saved ? diets.find(([value]) => value === saved.diet)?.[1] ?? saved.diet : '';
  const allergens = saved ? [...saved.allergens, saved.customAllergens].filter(Boolean).join(', ').replaceAll('_', ' ') : '';
  const sync = loading ? 'Loading profile…' : status || (!saved ? 'Profile unavailable' : form === saved ? 'Saved safety rules' : 'Unsaved changes');

  return (
    <section className={styles.page} aria-labelledby="profile-title">
      <header className={styles.pageHeader}>
        <div>
          <h1 id="profile-title">Safety profile</h1>
          <p>Enforced on restaurant search, cart updates, and orders through Chat and MCP.</p>
        </div>
        <p className={`${styles.sync} tabular-nums`} data-saved={Boolean(saved && form === saved && !busy)} role="status">{sync}</p>
      </header>
      {error && <p className={styles.error} role="alert">{error}</p>}
      <div className={styles.profileGrid}>
        {loading ? <p className={styles.meta}>Loading your profile…</p> : !form ? (
          <div className={styles.card}>
            <button className={styles.secondary} type="button" onClick={() => setRetry((value) => value + 1)}>Try again</button>
          </div>
        ) : (
          <form className={`${styles.card} ${styles.profileForm}`} onSubmit={save} aria-busy={busy !== null}>
            <fieldset className={styles.formFields} disabled={busy !== null}>
              <fieldset className={styles.group}>
                <legend>Default city</legend>
                <div className={styles.choices}>
                  {cities.map((city) => <label className={styles.choice} key={city}>
                    <input type="radio" name="city" value={city} checked={form.city === city} required onChange={() => change('city', city)} />
                    <span>{city}</span>
                  </label>)}
                </div>
              </fieldset>
              <fieldset className={styles.group}>
                <legend>Diet</legend>
                <div className={`${styles.choices} ${styles.segmented}`}>
                  {diets.map(([value, label]) => <label className={styles.choice} key={value}>
                    <input type="radio" name="diet" value={value} checked={form.diet === value} onChange={() => change('diet', value)} />
                    <span>{label}</span>
                  </label>)}
                </div>
              </fieldset>
              <fieldset className={styles.group}>
                <legend>Allergens to block</legend>
                <div className={`${styles.choices} ${styles.allergens}`}>
                  {canonicalAllergens.map(([value, label]) => <label className={styles.choice} key={value}>
                    <input type="checkbox" checked={form.allergens.includes(value)} onChange={(event) =>
                      change('allergens', event.target.checked ? [...form.allergens, value] : form.allergens.filter((entry) => entry !== value))} />
                    <span>{label}</span>
                  </label>)}
                </div>
                <div className={styles.field}>
                  <label htmlFor="allergens">Other allergens or aliases (optional)</label>
                  <input id="allergens" value={form.customAllergens} onChange={(event) => change('customAllergens', event.target.value)} aria-describedby="allergens-hint" />
                  <p className={styles.meta} id="allergens-hint">Separate entries with commas. The server converts recognized aliases to their canonical names.</p>
                </div>
              </fieldset>
              <div className={styles.profileBottom}>
                <div className={styles.field}>
                  <label htmlFor="budget">Default budget cap (₹)</label>
                  <input id="budget" type="number" min={50} max={50000} step={1} required inputMode="numeric" value={form.budget}
                    onChange={(event) => change('budget', event.target.value)} aria-describedby="budget-hint" />
                  <p className={styles.meta} id="budget-hint">Enter a whole rupee amount between <span className="tabular-nums">₹50</span> and <span className="tabular-nums">₹50,000</span>.</p>
                </div>
                <div className={styles.field}>
                  <label htmlFor="address">Delivery address (optional)</label>
                  <textarea id="address" autoComplete="street-address" maxLength={200} rows={2} value={form.address}
                    onChange={(event) => change('address', event.target.value)} placeholder="Street, building and neighbourhood" />
                </div>
              </div>
            </fieldset>
            <footer className={styles.formFooter}>
              <p className={styles.meta}>After changing your safety rules, review a fresh preview before placing an order.</p>
              <button className={styles.primary} type="submit" disabled={busy !== null}>{busy === 'save' ? 'Saving…' : 'Save profile'}</button>
            </footer>
          </form>
        )}
        <aside className={`${styles.card} ${styles.profileRail}`} aria-labelledby="saved-rules">
          <h2 id="saved-rules">Enforced everywhere</h2>
          {saved && <div className={`${styles.rules} tabular-nums`}>
            <dl>
              <div><dt>City</dt><dd>{saved.city || 'Not set'}</dd></div>
              <div><dt>Diet</dt><dd>{dietLabel}</dd></div>
              <div><dt>Blocked allergens</dt><dd>{allergens || 'None set'}</dd></div>
              <div><dt>Budget cap</dt><dd>₹{Number(saved.budget).toLocaleString('en-IN')}</dd></div>
              <div><dt>High-value gate</dt><dd>&gt; ₹2,000 (two steps)</dd></div>
            </dl>
          </div>}
          <div className={styles.accountRow}>
            <span className={`${styles.meta} tabular-nums`}>{email}</span>
            <button className={styles.secondary} type="button" onClick={logout} disabled={busy !== null}>
              {busy === 'logout' ? 'Logging out…' : 'Sign out'}
            </button>
          </div>
        </aside>
      </div>
    </section>
  );
}
