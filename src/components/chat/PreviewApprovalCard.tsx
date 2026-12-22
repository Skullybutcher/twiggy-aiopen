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

export default function PreviewApprovalCard({ preview, pending, busy, onAction, onPreview }: {
  preview: PreviewPayload | null;
  pending: PendingConfirmation | null;
  busy: boolean;
  onAction: (action: ChatAction) => void;
  onPreview: () => void;
}) {
  const active = pending !== null && (!preview || pending.confirmationId === preview.confirmation_id);
  const highValue = active && pending.requiresHighValueAck;
  const second = highValue && pending.highValuePrompted;
  const receipt = preview?.safety_receipt;
  return (
    <section className={styles.preview} aria-label="Order preview">
      <header className={styles.previewHeading}>
        <div><p className={styles.kicker}>Order preview</p><h3>{preview?.restaurant.name ?? 'Review your order'}</h3></div>
        {(preview || pending) && <strong>{rupees(preview?.total ?? pending!.total)}</strong>}
      </header>
      {preview && receipt ? (
        <>
          <ul className={styles.previewItems}>
            {preview.items.map((item) => (
              <li key={item.dishId}><span>{item.quantity} × {item.name}</span><strong>{rupees(item.subtotal)}</strong></li>
            ))}
          </ul>
          <dl className={styles.previewDetails}>
            <div><dt>Estimated delivery</dt><dd>{preview.eta_minutes} min</dd></div>
            <div><dt>Deliver to</dt><dd>{preview.address}</dd></div>
          </dl>
          <div className={styles.receipt}>
            <h4>Safety receipt</h4>
            <dl className={styles.previewDetails}>
              <div><dt>Diet checked</dt><dd>{receipt.diet_checked}</dd></div>
              <div><dt>Allergens checked</dt><dd>{receipt.allergens_checked.join(', ').replaceAll('_', ' ') || 'None specified'}</dd></div>
              <div><dt>Budget cap</dt><dd>{rupees(receipt.budget_cap)}</dd></div>
              <div><dt>Restaurant</dt><dd>{receipt.restaurant_open ? 'Open' : 'Closed'}</dd></div>
            </dl>
            {!!receipt.warnings.length && (
              <ul className={styles.warnings} aria-label="Safety warnings">
                {receipt.warnings.map((warning) => <li key={warning}>{warning}</li>)}
              </ul>
            )}
            <p className={styles.muted}>{receipt.disclaimer}</p>
          </div>
        </>
      ) : <p className={styles.muted}>Request a fresh preview to review the items and safety receipt before confirming.</p>}
      {active && (
        <>
          {highValue && <p className={styles.highValue} role={second ? 'status' : undefined}>
            {second ? 'Confirm again to place this order.' : 'Orders over ₹2,000 require a second confirmation.'}
          </p>}
          <div className={styles.previewActions}>
            {preview ? (
              <button type="button" className="button" disabled={busy} onClick={() => onAction(second ? 'confirm_high_value' : 'confirm')}>
                {second ? `Confirm High-Value Order (${rupees(pending.total)})` : highValue ? 'Confirm order details' : 'Confirm & Place Order'}
              </button>
            ) : <button type="button" className="button" onClick={onPreview} disabled={busy}>Preview my order</button>}
            <button type="button" className="button secondary" onClick={() => onAction('reject')} disabled={busy}>Cancel</button>
          </div>
        </>
      )}
    </section>
  );
}
