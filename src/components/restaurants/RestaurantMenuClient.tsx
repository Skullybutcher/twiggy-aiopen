'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { rupees } from '@/components/chat/LiveCartPanel';
import type { CartSnapshot } from '@/components/chat/LiveCartPanel';
import { previewCartQuantity } from '@/components/cart-preview';
import type { getRestaurantMenu } from '@/services/search';
import { profileReadout, useRestaurantProfile } from './restaurantPresentation';
import styles from './restaurants.module.css';

type Menu = Awaited<ReturnType<typeof getRestaurantMenu>>;
type Change = { dishId: string; quantity: number; method: 'POST' | 'PATCH' | 'DELETE' };
type Problem = { message: string; reasonCode?: string; replacement?: Change };
const dietLabels = { veg: 'Veg', egg: 'Contains egg', nonveg: 'Non-veg' };
const categories = [
  { key: 'veg', label: 'Vegetarian' },
  { key: 'jain', label: 'Jain friendly' },
  { key: 'egg', label: 'Egg dishes' },
  { key: 'nonveg', label: 'Non-vegetarian' },
  { key: 'other', label: 'Other dishes' },
];

function QuantityStepper({ dishId, name, quantity, busy, onChange }: {
  dishId: string;
  name: string;
  quantity: number;
  busy: boolean;
  onChange: (change: Change) => void;
}) {
  if (quantity === 0) return (
    <button type="button" className={styles.secondary} disabled={busy} aria-label={`Add ${name}`}
      onClick={() => onChange({ dishId, quantity: 1, method: 'POST' })}>+ Add</button>
  );

  return (
    <div className={`${styles.stepper} tabular-nums`}>
      <button type="button" disabled={busy} aria-label={quantity === 1 ? `Remove ${name}` : `Decrease ${name}`}
        onClick={() => onChange({ dishId, quantity: quantity - 1, method: quantity === 1 ? 'DELETE' : 'PATCH' })}>−</button>
      <span aria-label="Quantity">{quantity}</span>
      <button type="button" disabled={busy || quantity >= 20} aria-label={`Increase ${name}`}
        onClick={() => onChange({ dishId, quantity: quantity + 1, method: 'PATCH' })}>+</button>
    </div>
  );
}

export default function RestaurantMenuClient({ id }: { id: string }) {
  const [menu, setMenu] = useState<Menu | null>(null);
  const [cart, setCart] = useState<CartSnapshot | null>(null);
  const [loadError, setLoadError] = useState('');
  const [problem, setProblem] = useState<Problem | null>(null);
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const mutationInFlight = useRef(false);
  const profile = useRestaurantProfile();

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
    if (mutationInFlight.current || !cart || !menu) return;
    mutationInFlight.current = true;
    setBusy(true);
    setProblem(null);
    const { dishId, quantity, method } = change;
    const previous = cart;
    const dish = menu.permittedDishes.find((entry) => entry.id === dishId);
    const sameRestaurant = !cart.restaurant || cart.restaurant.id === menu.restaurant.id;
    if (sameRestaurant || replaceCart || method === 'DELETE') {
      setCart(previewCartQuantity(cart, dishId, quantity, dish ? {
        restaurant: menu.restaurant, name: dish.name, unitPrice: dish.price,
      } : undefined, replaceCart && !sameRestaurant));
    }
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
      setCart(previous);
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
      setCart(previous);
      setProblem({ message: 'Couldn’t confirm the cart update. Reload the page to check your cart.' });
    } finally {
      mutationInFlight.current = false;
      setBusy(false);
    }
  }

  if (!menu || !cart) return (
    <section className={styles.page} aria-label="Restaurant menu">
      <Link className={styles.quietLink} href="/restaurants">← All restaurants</Link>
      {loadError ? <div className={styles.error} role="alert">
        <span>{loadError}</span>
        <button type="button" className={styles.secondary} onClick={() => { setLoadError(''); setAttempt((value) => value + 1); }}>Try again</button>
      </div> : <p className={styles.feedback} role="status">Loading menu and cart…</p>}
    </section>
  );

  const { restaurant, permittedDishes, blockedDishes } = menu;
  const estimates = permittedDishes.flatMap(({ etaMinutes }) => etaMinutes === null ? [] : [etaMinutes]);
  const eta = estimates.length ? Math.min(...estimates) : null;
  const sameRestaurant = cart.restaurant?.id === restaurant.id;
  const quantityByDish = new Map(sameRestaurant ? cart.items.map(({ dishId, quantity }) => [dishId, quantity]) : []);
  const itemCount = cart.items.reduce((sum, item) => sum + item.quantity, 0);
  const replacement = problem?.reasonCode === 'CART_CONFLICT' && cart.restaurant && !sameRestaurant ? problem.replacement : undefined;
  const budget = cart.budgetCap ?? profile?.defaultBudget;
  const sections = categories.map(({ key, label }) => ({
    key, label, dishes: permittedDishes.filter((dish) =>
      (dish.vegType === 'veg' && dish.jainFriendly === true ? 'jain' : dish.vegType ?? 'other') === key),
  })).filter(({ dishes }) => dishes.length > 0);

  return (
    <section className={styles.page} aria-labelledby="restaurant-title">
      <Link className={styles.quietLink} href="/restaurants">← All restaurants</Link>
      <header className={styles.detailHeader}>
        <div>
          <h1 id="restaurant-title">{restaurant.name}</h1>
          <p className={styles.meta}>
            <span>{restaurant.cuisine} · {restaurant.city}</span>
            <span className={`${styles.availability} tabular-nums`} data-open={restaurant.open}>{restaurant.open ? 'Open' : 'Closed'}</span>
            <span className="tabular-nums" title="Usual hours">{restaurant.openHours || 'Hours unavailable'}</span>
          </p>
        </div>
        <div className={`${styles.detailMetrics} tabular-nums`}>
          <span>{restaurant.rating.toFixed(1)} ★ · {eta === null ? 'ETA unavailable' : `From ${eta} min`}</span>
          <span className={styles.meta}>{permittedDishes.length} safe · {blockedDishes.length} hidden</span>
        </div>
      </header>
      {replacement && (
        <div className={styles.conflict} role="alert">
          <p><code>CART_CONFLICT</code> · {problem?.message}</p>
          <div className={styles.actions}>
            <button type="button" className={styles.secondary} disabled={busy}
              onClick={() => void changeCart(replacement, true)}>Clear &amp; switch</button>
            <button type="button" className={styles.quietButton} onClick={() => setProblem(null)}>Dismiss</button>
          </div>
        </div>
      )}
      {problem && !replacement && (
        <div className={styles.error} role="alert">
          <span>{problem.reasonCode === 'CART_CONFLICT' ? 'The cart changed. Check the current quantities and try again.'
            : <>{problem.reasonCode && <><code>{problem.reasonCode}</code> · </>}{problem.message}</>}</span>
          <button type="button" className={styles.quietButton} onClick={() => setProblem(null)}>Dismiss</button>
        </div>
      )}
      <div className={styles.workspace}>
        <div className={styles.menu}>
          {sections.length > 0 && <nav className={styles.categories} aria-label="Menu categories">
            {sections.map(({ key, label }) => <a key={key} href={`#menu-${key}`}>{label}</a>)}
          </nav>}
          {!permittedDishes.length && <p className={styles.feedback}>No dishes match your safety profile.</p>}
          {sections.map(({ key, label, dishes }) => (
            <section className={styles.card} key={key} id={`menu-${key}`} aria-labelledby={`menu-title-${key}`}>
              <header className={styles.groupHeading}>
                <h2 id={`menu-title-${key}`}>{label}</h2>
                <span className={`${styles.meta} tabular-nums`}>{dishes.length} {dishes.length === 1 ? 'item' : 'items'}</span>
              </header>
              <ul className={styles.menuRows}>
                {dishes.map((dish) => (
                  <li key={dish.id}>
                    <div>
                      <h3>{dish.name}</h3>
                      <p className={`${styles.dishMeta} tabular-nums`}>
                        {dish.vegType ? dietLabels[dish.vegType] : 'Diet unverified'} · Spice {dish.spiceLevel}/5 ·{' '}
                        {dish.allergens === null ? 'Allergens unverified' : dish.allergens.length
                          ? dish.allergens.map((allergen) => allergen.replaceAll('_', ' ')).join(', ') : 'No listed allergens'}
                        {' · '}<span>{rupees(dish.price)}</span>
                      </p>
                      <p className={`${styles.meta} tabular-nums`}>{dish.prepMinutes} min prep</p>
                    </div>
                    <QuantityStepper dishId={dish.id} name={dish.name} quantity={quantityByDish.get(dish.id) ?? 0}
                      busy={busy} onChange={changeCart} />
                  </li>
                ))}
              </ul>
            </section>
          ))}
          <details className={`${styles.card} ${styles.hiddenDishes}`}>
            <summary>
              Hidden by your safety profile <span className="tabular-nums">· {blockedDishes.length}</span>
              {profile && <span className={`${styles.meta} tabular-nums`}>{profileReadout(profile)}</span>}
            </summary>
            {blockedDishes.length ? <ul className={styles.blockedRows}>{blockedDishes.map((dish) => <li key={dish.id}>
              <div><strong>{dish.name}</strong><p className={styles.meta}>{dish.message}</p></div>
              <code>{dish.reasonCode}</code>
            </li>)}</ul> : <p className={styles.emptyDrawer}>No dishes were blocked by your profile.</p>}
          </details>
        </div>
        <aside className={`${styles.card} ${styles.cart}`} aria-labelledby="cart-title">
          <header className={styles.cartHeading}>
            <h2 id="cart-title">Your cart</h2>
            <span className={`${styles.meta} tabular-nums`} role="status">{itemCount} {itemCount === 1 ? 'item' : 'items'}</span>
          </header>
          {cart.restaurant ? <p className={styles.meta}>
            <span>{cart.restaurant.name}</span>
            {cart.etaMinutes !== null && <span className="tabular-nums">ETA {cart.etaMinutes} min</span>}
          </p> : <p className={styles.meta}>Your cart is empty.</p>}
          <div className={styles.budget}>
            <div><span>Budget used</span><span className="tabular-nums">{rupees(cart.total)} / {budget === undefined ? 'Profile default' : rupees(budget)}</span></div>
            {budget !== undefined && budget > 0 && <progress aria-label="Budget used" aria-valuetext={`${rupees(cart.total)} of ${rupees(budget)}`}
              value={Math.min(cart.total, budget)} max={budget} />}
          </div>
          <ul className={styles.cartItems}>
            {cart.items.map((item) => <li key={item.dishId}>
              <span>{item.name}</span>
              <QuantityStepper dishId={item.dishId} name={item.name} quantity={item.quantity} busy={busy} onChange={changeCart} />
              <span className="tabular-nums">{rupees(item.subtotal)}</span>
            </li>)}
          </ul>
          <p className={styles.cartTotal}><strong>Total</strong><strong className="tabular-nums">{rupees(cart.total)}</strong></p>
          {cart.warnings.length > 0 && <ul className={styles.warnings}>{cart.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>}
          <Link className={styles.primary} href="/chat">Review &amp; confirm in Chat <span aria-hidden="true">→</span></Link>
        </aside>
      </div>
    </section>
  );
}
