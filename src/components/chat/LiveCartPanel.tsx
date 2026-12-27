import styles from './chat.module.css';
import type { ReactNode } from 'react';

export interface CartSnapshot {
  version?: number;
  restaurant: { id: string; name: string; city: string; open: boolean } | null;
  items: Array<{ dishId: string; name: string; quantity: number; unitPrice: number; subtotal: number; addedByName?: string }>;
  total: number;
  budgetCap: number | null;
  etaMinutes: number | null;
  warnings: string[];
}

export interface ActiveConstraints {
  excludedAllergens: string[];
  maxEtaMinutes: number | null;
}

const numberFormat = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });
export const rupees = (amount: number) => `₹${numberFormat.format(amount)}`;

export default function LiveCartPanel({ cart, constraints, busy, onRemove, onClear, onQuantity, groupControls }: {
  cart: CartSnapshot | null;
  constraints: ActiveConstraints;
  busy: boolean;
  onRemove: (dishId: string) => void;
  onClear: () => void;
  onQuantity: (dishId: string, quantity: number) => void;
  groupControls?: ReactNode;
}) {
  const hasItems = Boolean(cart?.items.length);
  const itemCount = cart?.items.reduce((count, item) => count + item.quantity, 0) ?? 0;
  const budget = cart?.budgetCap ?? null;
  return (
    <section className={styles.sidebarCard} aria-label="Live cart">
      <div className={styles.panelHeading}>
        <h2>Live cart</h2>
        {cart && <span className={`${styles.muted} tabular-nums`}>{itemCount} {itemCount === 1 ? 'item' : 'items'}</span>}
      </div>
      {cart?.restaurant && (
        <p className={styles.cartRestaurant}>
          <span>{cart.restaurant.name}</span>
          {typeof cart.restaurant.open === 'boolean' && (
            <span className={cart.restaurant.open ? styles.success : styles.blocked}>{cart.restaurant.open ? 'Open' : 'Closed'}</span>
          )}
          {cart.etaMinutes !== null && <span className="tabular-nums">ETA {cart.etaMinutes} min</span>}
        </p>
      )}
      <div className={styles.constraints}>
        <h3>Active rules</h3>
        {constraints.excludedAllergens.length || constraints.maxEtaMinutes !== null ? (
          <ul className={`${styles.constraintList} tabular-nums`}>
            {constraints.excludedAllergens.map((allergen) => (
              <li key={allergen}>No {allergen.replaceAll('_', ' ')}</li>
            ))}
            {constraints.maxEtaMinutes !== null && <li>≤ {constraints.maxEtaMinutes} min</li>}
          </ul>
        ) : <p className={styles.muted}>No extra rules for this chat.</p>}
      </div>
      {cart && (
        <div className={styles.budget}>
          <div className={styles.budgetHeading}>
            <span>Budget used</span>
            <span className="tabular-nums">{rupees(cart.total)} / {budget === null ? 'Profile default' : rupees(budget)}</span>
          </div>
          {budget !== null && budget > 0 && (
            <progress className={styles.budgetMeter} aria-label="Budget used" aria-valuetext={`${rupees(cart.total)} of ${rupees(budget)}`}
              value={Math.min(cart.total, budget)} max={budget} />
          )}
        </div>
      )}
      {hasItems && (
        <ul className={styles.cartItems}>
          {cart?.items.map((item) => (
            <li key={item.dishId}>
              <div>
                <strong>{item.name}</strong>
                <span className={`${styles.muted} tabular-nums`}>{item.quantity} × {rupees(item.unitPrice)}</span>
                {item.addedByName && <span className={styles.groupGuest}>Added by {item.addedByName}</span>}
              </div>
              <div>
                <strong className="tabular-nums">{rupees(item.subtotal)}</strong>
                <button type="button" className={styles.quietButton} disabled={busy} aria-label={`Decrease ${item.name} quantity`}
                  onClick={() => onQuantity(item.dishId, item.quantity - 1)}>−</button>
                <button type="button" className={styles.quietButton} disabled={busy || item.quantity >= 20} aria-label={`Increase ${item.name} quantity`}
                  onClick={() => onQuantity(item.dishId, item.quantity + 1)}>+</button>
                <button type="button" className={styles.quietButton} disabled={busy}
                  aria-label={`Remove ${item.name}`} onClick={() => onRemove(item.dishId)}>Remove</button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {cart && (
        <dl className={styles.cartTotal}>
          <dt>Total</dt><dd className="tabular-nums">{rupees(cart.total)}</dd>
        </dl>
      )}
      {!!cart?.warnings.length && (
        <ul className={styles.warnings} aria-label="Cart warnings">
          {cart.warnings.map((warning) => <li key={warning}>{warning}</li>)}
        </ul>
      )}
      <footer className={styles.cartFooter}>
        <p className={styles.muted}>{hasItems ? 'Review your order before confirming.' : cart ? 'Your cart is empty.' : 'Loading cart…'}</p>
        {hasItems && <button type="button" className={styles.quietButton} onClick={onClear} disabled={busy}>Clear cart</button>}
      </footer>
      {groupControls}
    </section>
  );
}
