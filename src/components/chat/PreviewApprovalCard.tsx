import type { PreviewPayload } from '@/agent/genie';
import { rupees } from './LiveCartPanel';
import styles from './chat.module.css';

export type ChatAction = 'confirm' | 'confirm_high_value' | 'reject';
export interface PendingConfirmation {
  confirmationId: string;
  total: number;
  requiresHighValueAck: boolean;
  highValuePrompted: boolean;
}

export default function PreviewApprovalCard({ preview, pending, city, busy, onAction, onPreview, cartItems }: {
  preview: PreviewPayload | null;
  pending: PendingConfirmation | null;
  city?: string;
  busy: boolean;
  onAction: (action: ChatAction) => void;
  onPreview: () => void;
  cartItems?: Array<{ dishId: string; quantity: number; addedByName?: string }>;
}) {
  const active = pending !== null && preview !== null && pending.confirmationId === preview.confirmation_id;
  const highValue = active && pending.requiresHighValueAck;
  const second = highValue && pending.highValuePrompted;
  const receipt = preview?.safety_receipt;
  const total = preview?.total ?? pending?.total;
  return (
    <section className={styles.preview} aria-label="Order preview">
      <header className={styles.previewHeading}>
        <div>
          <p className={styles.kicker}>Order preview</p>
          <h3>{preview?.restaurant.name ?? 'Review your order'}{city && <span className={styles.muted}> · {city}</span>}</h3>
        </div>
        {preview && <span className={`${styles.muted} tabular-nums`}>ETA {preview.eta_minutes} min</span>}
      </header>
      {preview ? (
        <ul className={`${styles.previewItems} tabular-nums`}>
          {preview.items.map((item) => {
            const guest = active ? cartItems?.find(line => line.dishId === item.dishId && line.quantity === item.quantity)?.addedByName : undefined;
            return <li key={item.dishId}><span>{item.quantity} × {item.name}
              {guest && <span className={styles.groupGuest}>Added by {guest}</span>}
            </span><strong>{rupees(item.subtotal)}</strong></li>;
          })}
        </ul>
      ) : <p className={styles.muted}>Request a fresh preview to review the items and safety receipt before confirming.</p>}
      {!preview && pending && <button type="button" className={styles.primaryButton} onClick={onPreview} disabled={busy}>Preview my order</button>}
      {total !== undefined && (
        <dl className={styles.previewTotal}>
          <dt>Total</dt><dd className="tabular-nums">{rupees(total)}</dd>
        </dl>
      )}
      {preview && receipt && (
        <>
          <p className={styles.address}><span className={styles.muted}>Deliver to</span> {preview.address}</p>
          <div className={styles.receipt}>
            <h4>Safety receipt</h4>
            <dl className={`${styles.previewDetails} tabular-nums`}>
              <div><dt>Diet checked</dt><dd>{receipt.diet_checked}</dd></div>
              <div><dt>Allergens checked</dt><dd>{receipt.allergens_checked.join(', ').replaceAll('_', ' ') || 'None specified'}</dd></div>
              <div><dt>Budget cap</dt><dd>{rupees(receipt.budget_cap)}</dd></div>
              <div><dt>Restaurant</dt><dd className={receipt.restaurant_open ? undefined : styles.blocked}>{receipt.restaurant_open ? 'Open' : 'Closed'}</dd></div>
            </dl>
            {!!receipt.warnings.length && (
              <ul className={styles.warnings} aria-label="Safety warnings">
                {receipt.warnings.map((warning) => <li key={warning}>{warning}</li>)}
              </ul>
            )}
            <p className={styles.muted}>{receipt.disclaimer}</p>
          </div>
        </>
      )}
      {active && (
        <>
          {highValue && <p className={styles.highValue} role={second ? 'status' : undefined}>
            {second ? 'Confirm again to place this order.' : <>Orders over <span className="tabular-nums">₹2,000</span> require a second confirmation.</>}
          </p>}
          <div className={styles.previewActions}>
            {preview ? (
              <button type="button" className={styles.primaryButton} disabled={busy} onClick={() => onAction(second ? 'confirm_high_value' : 'confirm')}>
                {second ? <>Confirm high-value order (<span className="tabular-nums">{rupees(pending.total)}</span>)</> : highValue ? 'Confirm order details' : 'Confirm & Place Order'}
              </button>
            ) : <button type="button" className={styles.primaryButton} onClick={onPreview} disabled={busy}>Preview my order</button>}
            <button type="button" className={styles.secondaryButton} onClick={() => onAction('reject')} disabled={busy}>Cancel</button>
          </div>
        </>
      )}
    </section>
  );
}
