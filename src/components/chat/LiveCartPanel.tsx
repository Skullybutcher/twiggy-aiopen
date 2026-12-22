import styles from './chat.module.css';

export interface CartSnapshot {
  restaurant: { id: string; name: string } | null;
  items: Array<{ dishId: string; name: string; quantity: number; unitPrice: number; subtotal: number }>;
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

export default function LiveCartPanel({ cart, constraints, busy, onRemove, onClear }: {
  cart: CartSnapshot | null;
  constraints: ActiveConstraints;
  busy: boolean;
  onRemove: (dishId: string) => void;
  onClear: () => void;
}) {
  const hasItems = Boolean(cart?.items.length);
  return (
    <section className={styles.sidebarCard} aria-label="Live cart">
      <div className={styles.panelHeading}>
        <h2>Live cart</h2>
        {hasItems && <button type="button" className={styles.quietButton} onClick={onClear} disabled={busy}>Clear cart</button>}
      </div>
      {cart?.restaurant && <p className={styles.restaurantName}>{cart.restaurant.name}</p>}
      {!hasItems && <p className={styles.muted}>{cart ? 'Your cart is empty.' : 'Loading cart…'}</p>}
      {hasItems && (
        <ul className={styles.cartItems}>
          {cart?.items.map((item) => (
            <li key={item.dishId}>
              <div>
                <strong>{item.name}</strong>
                <span className={styles.muted}>{item.quantity} × {rupees(item.unitPrice)}</span>
              </div>
              <div>
                <strong>{rupees(item.subtotal)}</strong>
                <button type="button" className={styles.quietButton} disabled={busy}
                  aria-label={`Remove ${item.name}`} onClick={() => onRemove(item.dishId)}>Remove</button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {cart && (
        <dl className={styles.cartTotals}>
          <div><dt>Total</dt><dd>{rupees(cart.total)}</dd></div>
          <div><dt>Budget cap</dt><dd>{cart.budgetCap === null ? 'Profile default' : rupees(cart.budgetCap)}</dd></div>
          {cart.etaMinutes !== null && <div><dt>Estimated delivery</dt><dd>{cart.etaMinutes} min</dd></div>}
        </dl>
      )}
      {!!cart?.warnings.length && (
        <ul className={styles.warnings} aria-label="Cart warnings">
          {cart.warnings.map((warning) => <li key={warning}>{warning}</li>)}
        </ul>
      )}
      <div className={styles.constraints}>
        <h3>Active chat constraints</h3>
        {constraints.excludedAllergens.length || constraints.maxEtaMinutes !== null ? (
          <ul className={styles.constraintList}>
            {constraints.excludedAllergens.map((allergen) => (
              <li key={allergen}>No {allergen.replaceAll('_', ' ')}</li>
            ))}
            {constraints.maxEtaMinutes !== null && <li>≤ {constraints.maxEtaMinutes} min</li>}
          </ul>
        ) : <p className={styles.muted}>None added in this chat.</p>}
      </div>
    </section>
  );
}
