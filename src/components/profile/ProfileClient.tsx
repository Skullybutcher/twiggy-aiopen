'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';

type Profile = { address: string | null; city: string | null; diet: string; allergens: string[]; defaultBudget: number };
type ProfileForm = { address: string; city: string; diet: string; allergens: string[]; customAllergens: string; budget: string };
const canonicalAllergens = [
  ['dairy', 'Dairy'], ['egg', 'Egg'], ['gluten', 'Gluten'], ['peanut', 'Peanut'],
  ['shellfish', 'Shellfish'], ['soy', 'Soy'], ['tree_nut', 'Tree nuts'],
] as const;
const knownAllergens = new Set<string>(canonicalAllergens.map(([value]) => value));
const cities = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'];
function formValues(profile: Profile): ProfileForm {
  return { address: profile.address ?? '', city: profile.city ?? '', diet: profile.diet, allergens: profile.allergens.filter((value) => knownAllergens.has(value)), customAllergens: profile.allergens.filter((value) => !knownAllergens.has(value)).join(', '), budget: String(profile.defaultBudget) };
}

export default function ProfileClient() {
  const router = useRouter();
  const [form, setForm] = useState<ProfileForm | null>(null);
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
        if (!controller.signal.aborted) { setForm(formValues(profile)); setLoading(false); }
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
      setForm(formValues(await response.json())); setStatus('Profile saved. You’re all set.');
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
  return (
    <section className="profile-layout">
      <div className="form-intro"><h1>My profile</h1><p className="lead">Manage your delivery and food preferences.</p><p className="form-note">Updating safety settings makes any unconfirmed order preview stale. Review a new preview before placing your order.</p></div>
      <div className="form-panel"><h2>Delivery and preferences</h2>
        {loading ? <p className="loading" role="status">Loading your profile…</p> : !form ? <><p className="notice error" role="alert">{error}</p><button className="button" onClick={() => setRetry((value) => value + 1)}>Try again</button></> : <form onSubmit={save} aria-busy={busy !== null}>
          <fieldset disabled={busy !== null} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
            <div className="field"><label htmlFor="address">Delivery address <span className="hint">(optional)</span></label><textarea id="address" autoComplete="street-address" maxLength={200} rows={2} value={form.address} onChange={(event) => change('address', event.target.value)} placeholder="Street, building and neighbourhood" /></div>
            <div className="form-grid"><div className="field"><label htmlFor="city">City</label><select id="city" value={form.city} onChange={(event) => change('city', event.target.value)} required><option value="" disabled>Choose your city</option>{cities.map((city) => <option key={city}>{city}</option>)}</select></div>
              <div className="field"><label htmlFor="diet">Diet</label><select id="diet" value={form.diet} onChange={(event) => change('diet', event.target.value)}><option value="veg">Vegetarian</option><option value="jain">Jain</option><option value="eggetarian">Eggetarian</option><option value="nonveg">Non-vegetarian</option></select></div></div>
            <fieldset style={{ border: '1px solid var(--line)', borderRadius: 8, margin: '0 0 18px', padding: 12, minWidth: 0 }}>
              <legend>Allergens to avoid</legend>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px 18px' }}>
                {canonicalAllergens.map(([value, label]) => (
                  <label key={value} style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                    <input type="checkbox" style={{ width: '1.1rem', minHeight: '1.1rem', accentColor: 'var(--accent)' }}
                      checked={form.allergens.includes(value)} onChange={(event) =>
                        change('allergens', event.target.checked ? [...form.allergens, value] : form.allergens.filter((entry) => entry !== value))
                      } />{label}
                  </label>
                ))}
              </div>
            </fieldset>
            <div className="field">
              <label htmlFor="allergens">Other allergens or aliases (optional)</label>
              <input id="allergens" value={form.customAllergens} onChange={(event) => change('customAllergens', event.target.value)} aria-describedby="allergens-hint" />
              <p className="hint" id="allergens-hint">Separate entries with commas. The server converts recognized aliases to their canonical names.</p>
            </div>
            <div className="field"><label htmlFor="budget">Default budget (₹)</label><input id="budget" type="number" min={50} max={50000} step={1} required inputMode="numeric" value={form.budget} onChange={(event) => change('budget', event.target.value)} aria-describedby="budget-hint" /><p className="hint" id="budget-hint">A whole rupee amount, from ₹50 to ₹50,000.</p></div>
          </fieldset>
          <hr className="form-divider" /><p className="notice error" role="alert">{error}</p><p className="notice" role="status">{status}</p>
          <div className="form-actions"><button className="button" type="submit" disabled={busy !== null}>{busy === 'save' ? 'Saving…' : 'Save preferences'} <span aria-hidden="true">↗</span></button><button className="button secondary" type="button" onClick={logout} disabled={busy !== null}>{busy === 'logout' ? 'Logging out…' : 'Log out'}</button></div>
        </form>}
      </div>
    </section>
  );
}
