'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { money, orderTime, statusLabels } from '@/components/orders/OrderPresentation';
import { isTerminalOrder } from '@/components/orders/useOrderEvents';
import { orderTracker } from '@/lib/order-tracker';
import type { OrderTracker } from '@/lib/order-tracker';
import styles from './chat.module.css';

const stages = ['Confirmed', 'Preparing', 'Out for delivery', 'Delivered'];
const stageIndex = { PLACED: 0, ACCEPTED: 0, PREPARING: 1, OUT_FOR_DELIVERY: 2, DELIVERED: 3 };
type Update = (order: OrderTracker, reconnecting: boolean) => void;
type Subscription = { source: EventSource; listeners: Set<Update>; latest?: OrderTracker };
const subscriptions = new Map<string, Subscription>();

// Placement and later tracking replies for the same order share one stream.
export function subscribeTracker(id: string, update: Update) {
  let subscription = subscriptions.get(id);
  if (!subscription) {
    const source = new EventSource(`/api/orders/${encodeURIComponent(id)}/events?format=tracker`);
    const active: Subscription = { source, listeners: new Set() };
    subscriptions.set(id, active);
    source.onerror = () => {
      if (active.latest) active.listeners.forEach((listener) => listener(active.latest!, true));
    };
    source.addEventListener('order_status', (event) => {
      let next: OrderTracker;
      try { next = orderTracker.parse(JSON.parse(event.data)); } catch { return; }
      if (next.orderId !== id || subscriptions.get(id) !== active) return;
      active.latest = next;
      if (isTerminalOrder(next.status)) {
        source.close();
        subscriptions.delete(id);
      }
      active.listeners.forEach((listener) => listener(next, false));
    });
    subscription = active;
  }
  const current = subscription;
  current.listeners.add(update);
  if (current.latest) update(current.latest, false);
  return () => {
    current.listeners.delete(update);
    if (!current.listeners.size && subscriptions.get(id) === current) {
      current.source.close();
      subscriptions.delete(id);
    }
  };
}

export default function LiveOrderTracker({ initial }: { initial: OrderTracker }) {
  const [order, setOrder] = useState(initial);
  const [reconnecting, setReconnecting] = useState(false);
  const terminal = isTerminalOrder(order.status);
  useEffect(() => {
    if (terminal) return;
    return subscribeTracker(order.orderId, (next, retrying) => {
      setOrder(next);
      setReconnecting(retrying);
    });
  }, [order.orderId, terminal]);

  const step = order.status === 'CANCELLED' ? -1 : stageIndex[order.status];
  return (
    <section className={styles.orderTracker} aria-label="Live order tracker">
      <header>
        <strong>{order.restaurantName}</strong>
        <Link href={`/orders/${order.orderId}`}>Order #{order.orderId.slice(0, 8).toUpperCase()}</Link>
      </header>
      <div role="status" className={styles.orderStatus}>
        <span data-active={!terminal} data-cancelled={order.status === 'CANCELLED'}>{statusLabels[order.status]}</span>
        {!terminal && <span>{order.eta} min remaining</span>}
        {reconnecting && !terminal && <span>Reconnecting…</span>}
      </div>
      {step >= 0 && <ol className={styles.orderSteps}>
        {stages.map((stage, index) => <li key={stage} data-reached={index <= step}
          aria-current={step === index ? 'step' : undefined}>{stage}</li>)}
      </ol>}
      <footer><span>{order.itemsSummary} · {money(order.total)}</span>
        <time dateTime={order.updatedAt}>{orderTime.format(new Date(order.updatedAt))} IST</time>
      </footer>
    </section>
  );
}
