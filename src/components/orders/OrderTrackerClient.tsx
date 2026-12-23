'use client';

import Link from 'next/link';
import { useState } from 'react';
import { canCancelOrder, ORDER_PROGRESSION } from '@/domain/lifecycle';
import type { OrderStatus } from '@/domain/lifecycle';
import { money, orderTime, OrderMeta, StatusBadge, statusLabels, useOrderRestaurant } from './OrderPresentation';
import { useOrderEvents } from './useOrderEvents';
import type { OrderSnapshot } from './useOrderEvents';
import styles from './orders.module.css';

const stageLabels = ['Placed', 'Accepted', 'Preparing', 'Out for delivery', 'Delivered'];
const eventDetails: Record<OrderStatus, string> = {
  PLACED: 'The order was recorded.',
  ACCEPTED: 'The kitchen accepted the order.',
  PREPARING: 'The kitchen started preparing your order.',
  OUT_FOR_DELIVERY: 'Your order is on its way.',
  DELIVERED: 'Delivery was marked complete.',
  CANCELLED: 'The order was cancelled.',
};

export default function OrderTrackerClient({ initial, observedAt }: { initial: OrderSnapshot; observedAt: number }) {
  const updates = useOrderEvents(initial.id, initial, observedAt);
  const order = updates.order ?? initial;
  const estimatedArrival = (updates.observedAt ?? observedAt) + order.etaRemainingMinutes * 60_000;
  const restaurant = useOrderRestaurant(initial.restaurantId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function cancel() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const response = await fetch(`/api/orders/${order.id}/cancel`, { method: 'POST' });
      if (!response.ok) {
        setError(response.status === 409 ? 'This order has already progressed beyond cancellation.' : 'Couldn’t cancel the order. Please try again.');
        return;
      }
      updates.updateOrder(await response.json() as OrderSnapshot);
    } catch { setError('Connection interrupted. Please try again.'); }
    finally { setBusy(false); }
  }
  const completed = updates.terminal;
  const live = updates.connection === 'live';
  const connectionLabel = completed ? 'Completed' : live ? 'Live updates'
    : updates.connection === 'reconnecting' ? 'Reconnecting' : 'Connecting';
  const canCancel = canCancelOrder(order.status);
  const progress = order.status === 'CANCELLED' ? -1 : ORDER_PROGRESSION.indexOf(order.status);
  const timeline = [...order.timeline].reverse();
  const orderStatus = statusLabels[order.status];

  return (
    <section className={styles.page} aria-labelledby="tracker-title">
      <div className={styles.row}>
        <Link className={styles.quietLink} href="/orders">← All orders</Link>
        <span className={`${styles.connection} tabular-nums`} data-live={live} role="status">{connectionLabel}</span>
      </div>
      <header className={`${styles.row} ${styles.trackerHeader}`}>
        <div>
          <h1 id="tracker-title">{restaurant?.name ?? 'Order tracker'}</h1>
          <OrderMeta id={order.id} at={order.placedAt} city={restaurant?.city} fullId />
        </div>
        {!completed && <div className={`${styles.eta} tabular-nums`}>
          <strong>{order.etaRemainingMinutes} min</strong>
          <span className={styles.meta}>Estimated arrival · {orderTime.format(new Date(estimatedArrival))} IST</span>
        </div>}
      </header>
      <div className={styles.workspace}>
        <div className={styles.trackerMain}>
          <section className={`${styles.card} ${styles.panel}`} aria-labelledby="progress-title">
            <header className={styles.row}>
              <h2 id="progress-title">{orderStatus}</h2><StatusBadge status={order.status} />
            </header>
            {order.status === 'CANCELLED' ? <p className={styles.problem}>This order was cancelled.</p> : (
              <ol className={styles.stepper} aria-label="Delivery progress">
                {ORDER_PROGRESSION.map((stage, index) => (
                  <li key={stage} aria-current={stage === order.status ? 'step' : undefined}
                    data-step={index < progress || order.status === 'DELIVERED' ? 'complete' : index === progress ? 'current' : 'upcoming'}>
                    <span className={styles.stepDot} aria-hidden="true">{index < progress || order.status === 'DELIVERED' ? '✓' : ''}</span>
                    <span>{stageLabels[index]}</span>
                  </li>
                ))}
              </ol>
            )}
            {canCancel && <footer className={`${styles.row} ${styles.progressFooter}`}>
              <span className={styles.meta}>You can cancel until the kitchen begins preparing.</span>
              <button type="button" className={styles.secondary} disabled={busy} onClick={cancel}>
                {busy ? 'Cancelling…' : 'Cancel order'}
              </button>
            </footer>}
            {error && <p role="alert" className={styles.problem}>{error}</p>}
          </section>
          <section className={`${styles.card} ${styles.panel}`} aria-labelledby="timeline-title">
            <header className={styles.row}><h2 id="timeline-title">Order timeline</h2></header>
            {timeline.length ? <ol className={styles.timeline}>
              {timeline.map((event) => (
                <li key={event.status} data-status={event.status}>
                  <div className={styles.row}>
                    <p><time className={`${styles.meta} tabular-nums`} dateTime={event.at}>{orderTime.format(new Date(event.at))} IST</time> {statusLabels[event.status]}</p>
                    <StatusBadge status={event.status} />
                  </div>
                  <p className={styles.meta}>{eventDetails[event.status]}</p>
                </li>
              ))}
            </ol> : <p className={styles.meta}>No order events yet.</p>}
          </section>
        </div>
        <section className={`${styles.card} ${styles.panel} ${styles.receipt}`} aria-labelledby="receipt-title">
          <header>
            <h2 id="receipt-title">Safety receipt</h2>
            <p className={styles.meta}>{restaurant?.name && `${restaurant.name} · `}Deliver to {order.address}</p>
          </header>
          <ul className={`${styles.receiptItems} tabular-nums`}>
            {order.items.map((item) => <li key={item.id} className={styles.row}>
              <span>{item.quantity} × {item.name}<small>{money(item.unitPrice)} each</small></span>
              <span>{money(item.quantity * item.unitPrice)}</span>
            </li>)}
          </ul>
          <p className={styles.row}><strong>Total</strong><strong className={`${styles.amount} tabular-nums`}>{money(order.total)}</strong></p>
          <p className={`${styles.meta} tabular-nums`}>Original estimate · {order.promisedEta} min</p>
          <div className={styles.guardrails}>
            <h3>Verified guardrails</h3>
            <p className={styles.meta}>The diet, allergen exclusions, and budget cap used at checkout are unavailable on this receipt.</p>
          </div>
          <Link className={styles.secondary} href="/chat">Order again in Chat →</Link>
        </section>
      </div>
    </section>
  );
}
