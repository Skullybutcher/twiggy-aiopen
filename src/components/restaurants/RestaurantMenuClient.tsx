'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { rupees } from '@/components/chat/LiveCartPanel';
import type { CartSnapshot } from '@/components/chat/LiveCartPanel';
import type { getRestaurantMenu } from '@/services/search';

type Menu = Awaited<ReturnType<typeof getRestaurantMenu>>;
type Change = { dishId: string; quantity: number; method: 'POST' | 'PATCH' | 'DELETE' };
type Problem = { message: string; reasonCode?: string; replacement?: Change };
const dietLabels = { veg: 'Vegetarian', egg: 'Contains egg', nonveg: 'Non-vegetarian' };

export default function RestaurantMenuClient({ id }: { id: string }) {
  const [menu, setMenu] = useState<Menu | null>(null);
  const [cart, setCart] = useState<CartSnapshot | null>(null);
  const [loadError, setLoadError] = useState('');
  const [problem, setProblem] = useState<Problem | null>(null);
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const mutationInFlight = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    const options = { cache: 'no-store' as const, signal: controller.signal };
    async function load() {
      try {
        const [menuResponse, cartResponse] = await Promise.all([
          fetch(`/api/restaurants/${encodeURIComponent(id)}/menu`, options),
          fetch('/api/cart', options),
        ]);
        if (menuResponse.status === 401 || cartResponse.status === 401) { window.location.assign('/login'); return; }
        if (!menuResponse.ok || !cartResponse.ok) throw new Error(menuResponse.status === 404
          ? 'Restaurant not found.' : 'Couldn’t load the menu and cart. Please try again.');
        const [nextMenu, nextCart] = await Promise.all([menuResponse.json(), cartResponse.json()]);
        if (!controller.signal.aborted) { setMenu(nextMenu); setCart(nextCart); }
      } catch (cause) {
        if (!controller.signal.aborted) setLoadError(cause instanceof Error && cause.name !== 'TypeError'
          ? cause.message : 'Couldn’t load the menu and cart. Please try again.');
      }
    }
    void load();
    return () => controller.abort();
  }, [id, attempt]);

  async function changeCart(change: Change, replaceCart = false) {
    if (mutationInFlight.current) return;
    mutationInFlight.current = true;
    setBusy(true);
    setProblem(null);
    const { dishId, quantity, method } = change;
    try {
      const response = await fetch(method === 'DELETE' ? `/api/cart?dishId=${encodeURIComponent(dishId)}` : '/api/cart',
        method === 'DELETE' ? { method } : {
          method, headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ dishId, quantity, ...(replaceCart ? { replaceCart } : {}) }),
        });
      if (response.status === 401) { window.location.assign('/login'); return; }
      if (response.ok) {
        setCart(await response.json());
        return;
      }
      const body = await response.json().catch(() => null);
      if (response.status === 422 && typeof body?.error?.message === 'string') {
        const { message, reasonCode } = body.error;
        setProblem({ message, reasonCode, replacement: reasonCode === 'CART_CONFLICT' && !replaceCart ? change : undefined });
      } else {
        if (response.status === 409) {
          const refreshed = await fetch('/api/cart', { cache: 'no-store' });
          if (refreshed.ok) setCart(await refreshed.json());
        }
        setProblem({ message: response.status === 409 ? 'The cart changed. Check the current quantities and try again.' : 'Couldn’t update your cart. Please try again.' });
      }
    } catch {
      setProblem({ message: 'Couldn’t confirm the cart update. Reload the page to check your cart.' });
    } finally {
      mutationInFlight.current = false;
      setBusy(false);
    }
  }

  if (!menu || !cart) return <section>
    <Link href="/restaurants">← Restaurants</Link>
    {loadError ? <div className="notice error"><p role="alert">{loadError}</p>
      <button type="button" className="button secondary" onClick={() => { setLoadError(''); setAttempt((value) => value + 1); }}>Try again</button>
    </div> : <p className="loading" role="status">Loading menu and cart…</p>}
  </section>;

  const { restaurant, permittedDishes, blockedDishes } = menu;
  const estimates = permittedDishes.flatMap(({ etaMinutes }) => etaMinutes === null ? [] : [etaMinutes]);
  const eta = estimates.length ? Math.min(...estimates) : null;
  const quantityByDish = new Map(cart.items.map(({ dishId, quantity }) => [dishId, quantity]));
  const itemCount = cart.items.reduce((sum, item) => sum + item.quantity, 0);

  return <section>
    <Link href="/restaurants">← Restaurants</Link>
    <h1 style={{ marginTop: 16 }}>{restaurant.name}</h1>
    <p>{restaurant.cuisine} · {restaurant.city} · {restaurant.rating.toFixed(1)} ★</p>
    <p><strong style={{ color: restaurant.open ? 'var(--accent)' : '#ffe1a1' }}>{restaurant.open ? 'Open' : 'Closed'}</strong>
      {' · '}{eta === null ? 'ETA unavailable' : `From ${eta} min`} · Usual hours {restaurant.openHours || 'unavailable'}</p>
    <aside className="form-panel" aria-label="Cart summary" style={{ position: 'sticky', top: 0, zIndex: 1, marginBlock: 20, padding: 16 }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
        <strong role="status">{itemCount} {itemCount === 1 ? 'item' : 'items'} · {rupees(cart.total)}
          {cart.restaurant && ` · ${cart.restaurant.name}`}</strong>
        <Link className="button" href="/chat">Review &amp; Checkout with Genie</Link>
      </div>
      {cart.warnings.length > 0 && <ul style={{ color: '#ffe1a1' }}>{cart.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>}
      {problem && <div className="notice error" style={{ marginTop: 10, marginBottom: 0 }}>
        <div role="alert">{problem.reasonCode && <strong>{problem.reasonCode} · </strong>}{problem.message}</div>
        {problem.replacement && <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
          <button type="button" className="button" disabled={busy}
            onClick={() => { if (problem.replacement) void changeCart(problem.replacement, true); }}>Replace cart with this restaurant</button>
          <button type="button" className="button secondary" onClick={() => setProblem(null)}>Keep current cart</button>
        </div>}
      </div>}
    </aside>
    <h2>Menu</h2>
    {!permittedDishes.length && <p>No dishes match your safety profile.</p>}
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 260px), 1fr))', gap: 14 }}>
      {permittedDishes.map((dish) => {
        const quantity = quantityByDish.get(dish.id) ?? 0;
        return <article className="form-panel" key={dish.id} style={{ padding: 18 }}>
          <h3 style={{ marginTop: 0 }}>{dish.name}</h3>
          <p><strong>{rupees(dish.price)}</strong></p>
          <p className="hint">{dish.vegType ? dietLabels[dish.vegType] : 'Diet unverified'} · Spice {dish.spiceLevel}/5 · {dish.prepMinutes} min prep</p>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 12 }}>
            {quantity === 0 ? <button type="button" className="button secondary" disabled={busy}
              aria-label={`Add ${dish.name}`} onClick={() => void changeCart({ dishId: dish.id, quantity: 1, method: 'POST' })}>+ Add</button>
              : <>
                <button type="button" className="button secondary" disabled={busy} aria-label={quantity === 1 ? `Remove ${dish.name}` : `Decrease ${dish.name}`}
                  onClick={() => void changeCart({ dishId: dish.id, quantity: quantity - 1, method: quantity === 1 ? 'DELETE' : 'PATCH' })}>−</button>
                <span aria-label="Quantity">{quantity}</span>
                <button type="button" className="button secondary" disabled={busy || quantity >= 20} aria-label={`Increase ${dish.name}`}
                  onClick={() => void changeCart({ dishId: dish.id, quantity: quantity + 1, method: 'PATCH' })}>+</button>
              </>}
          </div>
        </article>;
      })}
    </div>
    <details className="form-panel" style={{ marginTop: 20 }}>
      <summary>Hidden by your safety profile ({blockedDishes.length})</summary>
      {blockedDishes.length ? <ul>{blockedDishes.map((dish) => <li key={dish.id}>
        <strong>{dish.name}</strong> · <code>{dish.reasonCode}</code> · {dish.message}
      </li>)}</ul> : <p>No dishes were blocked by your profile.</p>}
    </details>
  </section>;
}
