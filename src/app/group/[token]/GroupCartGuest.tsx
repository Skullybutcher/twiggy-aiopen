'use client';

import { useEffect, useRef, useState } from 'react';
import type { viewGroupCart } from '@/services/cart';
import styles from './group.module.css';

type Snapshot = Awaited<ReturnType<typeof viewGroupCart>> & { expiresAt: string };
const rupees = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });

export default function GroupCartGuest({ token }: { token: string }) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [guestName, setGuestName] = useState('');
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [gone, setGone] = useState(false);
  const [pending, setPending] = useState(false);
  const [now, setNow] = useState(0);
  const write = useRef<AbortController | null>(null);
  const endpoint = `/api/group/${encodeURIComponent(token)}`;

  useEffect(() => {
    if (gone) return;
    const controller = new AbortController();
    const tick = window.setInterval(() => setNow(Date.now()), 1000);
    let poll: number;
    async function refresh() {
      try {
        const response = await fetch(endpoint, { cache: 'no-store', signal: controller.signal });
        if (response.status === 404 || response.status === 410) { setGone(true); return; }
        if (!response.ok) throw new Error();
        setSnapshot(await response.json());
        setError(previous => previous === 'Couldn’t load the group cart. Retrying…' ? '' : previous);
      } catch {
        if (!controller.signal.aborted) setError('Couldn’t load the group cart. Retrying…');
      }
      if (!controller.signal.aborted) poll = window.setTimeout(refresh, 3000);
    }
    setNow(Date.now());
    void refresh();
    return () => {
      controller.abort();
      write.current?.abort();
      window.clearTimeout(poll);
      window.clearInterval(tick);
    };
  }, [endpoint, gone]);

  async function add(dishId: string, name: string) {
    if (write.current || !guestName.trim()) return;
    const controller = new AbortController();
    write.current = controller;
    setPending(true);
    setStatus('');
    setError('');
    try {
      const response = await fetch(`${endpoint}/items`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: controller.signal,
        body: JSON.stringify({ guestName, dishId, quantity: 1 }),
      });
      if (response.status === 404 || response.status === 410) { setGone(true); return; }
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(body?.error?.message ?? body?.error ?? 'Couldn’t add the dish.');
      }
      setStatus(`${name} added.`);
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Couldn’t add the dish.');
    } finally {
      write.current = null;
      if (!controller.signal.aborted) setPending(false);
    }
  }

  const seconds = snapshot && now ? Math.max(0, Math.ceil((Date.parse(snapshot.expiresAt) - now) / 1000)) : null;
  const closed = gone || seconds === 0;
  return <section className={styles.page}>
    <h1>{snapshot?.restaurant.name ?? 'Group cart'}</h1>
    <p>Only the host can confirm and place this order.</p>
    {closed ? <p role="status">This group link is closed or expired.</p> : <>
      {error && <p role="alert">{error}</p>}
      {status && <p role="status">{status}</p>}
      {!snapshot ? <p role="status">Loading group cart…</p> : <>
        {seconds !== null && <p>Invite expires in {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}</p>}
        <div className={styles.grid}>
          <section className={styles.card} aria-label="Menu">
            <h2>Menu</h2>
            <label>Your name <input autoComplete="given-name" required maxLength={40} value={guestName}
              onChange={event => setGuestName(event.target.value)} /></label>
            {snapshot.permittedDishes.length ? <ul>{snapshot.permittedDishes.map(dish => <li key={dish.id}>
              <span>{dish.name} · ₹{rupees.format(dish.price)}</span>
              <button type="button" disabled={pending || !guestName.trim()} aria-label={`Add ${dish.name}`}
                onClick={() => void add(dish.id, dish.name)}>+ Add</button>
            </li>)}</ul> : <p>No dishes can be added under the host’s current rules and remaining budget.</p>}
          </section>
          <section className={styles.card} aria-label="Shared cart">
            <h2>Shared cart</h2>
            <ul>{snapshot.cart.items.map(item => <li key={item.dishId}>
              <span>{item.quantity} × {item.name}{item.addedByName && <small>Added by {item.addedByName}</small>}</span>
              <span>₹{rupees.format(item.subtotal)}</span>
            </li>)}</ul>
            <p>Total ₹{rupees.format(snapshot.cart.total)} · ₹{rupees.format(snapshot.cart.budgetRemaining)} remaining</p>
          </section>
        </div>
      </>}
    </>}
  </section>;
}
