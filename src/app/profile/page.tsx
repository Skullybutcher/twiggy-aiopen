'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';

type Profile = { address: string | null; city: string | null; diet: string; allergens: string[]; defaultBudget: number };
type ProfileForm = { address: string; city: string; diet: string; allergens: string; budget: string };
const cities = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'];
function formValues(profile: Profile): ProfileForm {
  return { address: profile.address ?? '', city: profile.city ?? '', diet: profile.diet, allergens: profile.allergens.join(', '), budget: String(profile.defaultBudget) };
}

export default function ProfilePage() {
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
  function change(field: keyof ProfileForm, value: string) {
    setForm((current) => current ? { ...current, [field]: value } : null);
    setStatus(''); setError('');
  }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!form) return;
    setBusy('save'); setError(''); setStatus('Saving your preferences…');
    try {
      const response = await fetch('/api/profile', {
        method: 'PATCH', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ address: form.address, city: form.city, diet: form.diet, allergens: form.allergens.split(',').map((value) => value.trim()).filter(Boolean), default_budget: Number(form.budget) }),
      });
      if (response.status === 401) { router.replace('/login'); return; }
      if (!response.ok) {
        setError(response.status === 400 ? 'Check your profile details. Budget must be a whole amount between ₹50 and ₹50,000.' : 'We couldn’t save your profile. Please try again.');
        setStatus(''); return;
      }
      setForm(formValues(await response.json())); setStatus('Profile saved. You’re all set.');
    } catch {
      setError('Couldn’t connect. Your changes haven’t been saved. Please try again.'); setStatus('');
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
      <div className="form-intro"><p className="eyebrow">Your seat at the table</p><h1>Make it<br />your kind of good.</h1><p className="lead">A few preferences to help Genie get to know your taste. Update them whenever life changes.</p><p className="form-note">Allergens can be entered as a comma-separated list. Include anything you need to avoid.</p></div>
      <div className="form-panel"><h2>My profile</h2>
        {loading ? <p className="loading" role="status">Loading your profile…</p> : !form ? <><p className="notice error" role="alert">{error}</p><button className="button" onClick={() => setRetry((value) => value + 1)}>Try again</button></> : <form onSubmit={save} aria-busy={busy !== null}>
          <fieldset disabled={busy !== null} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
            <legend className="eyebrow">Delivery & preferences</legend>
            <div className="field"><label htmlFor="address">Delivery address <span className="hint">(optional)</span></label><textarea id="address" autoComplete="street-address" maxLength={200} rows={2} value={form.address} onChange={(event) => change('address', event.target.value)} placeholder="Street, building and neighbourhood" /></div>
            <div className="form-grid"><div className="field"><label htmlFor="city">City</label><select id="city" value={form.city} onChange={(event) => change('city', event.target.value)} required><option value="" disabled>Choose your city</option>{cities.map((city) => <option key={city}>{city}</option>)}</select></div>
              <div className="field"><label htmlFor="diet">Diet</label><select id="diet" value={form.diet} onChange={(event) => change('diet', event.target.value)}><option value="veg">Vegetarian</option><option value="jain">Jain</option><option value="eggetarian">Eggetarian</option><option value="nonveg">Non-vegetarian</option></select></div></div>
            <div className="field"><label htmlFor="allergens">Allergens to avoid</label><input id="allergens" value={form.allergens} onChange={(event) => change('allergens', event.target.value)} aria-describedby="allergens-hint" placeholder="e.g. peanut, dairy" /><p className="hint" id="allergens-hint">Separate with commas. Leave empty if you have no allergens to add.</p></div>
            <div className="field"><label htmlFor="budget">Default budget (₹)</label><input id="budget" type="number" min={50} max={50000} step={1} required inputMode="numeric" value={form.budget} onChange={(event) => change('budget', event.target.value)} aria-describedby="budget-hint" /><p className="hint" id="budget-hint">A whole rupee amount, from ₹50 to ₹50,000.</p></div>
          </fieldset>
          <hr className="form-divider" /><p className="notice error" role="alert">{error}</p><p className="notice" role="status">{status}</p>
          <div className="form-actions"><button className="button" type="submit" disabled={busy !== null}>{busy === 'save' ? 'Saving…' : 'Save preferences'} <span aria-hidden="true">↗</span></button><button className="button secondary" type="button" onClick={logout} disabled={busy !== null}>{busy === 'logout' ? 'Logging out…' : 'Log out'}</button></div>
        </form>}
      </div>
    </section>
  );
}
