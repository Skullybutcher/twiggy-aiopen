'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { canCancelOrder } from '@/domain/lifecycle';
import type { listOrders } from '@/services/orders';
import { money, OrderMeta, StatusBadge, terminal, useOrderRestaurant } from './OrderPresentation';
import styles from './orders.module.css';

type Entry = Omit<Awaited<ReturnType<typeof listOrders>>['orders'][number], 'placedAt'> & { placedAt: string };
const filters = ['All', 'Active', 'Past'] as const;

function ActiveOrder({ order, onCancelled }: { order: Entry; onCancelled: (id: string) => void }) {
  const router = useRouter();
  const restaurant = useOrderRestaurant(order.restaurantId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const cancelling = useRef(false);

  async function cancel() {
    if (cancelling.current || !canCancelOrder(order.status)) return;
    cancelling.current = true;
    setBusy(true);
    setError('');
    try {
      const response = await fetch(`/api/orders/${order.id}/cancel`, { method: 'POST' });
      if (response.ok) onCancelled(order.id);
      else {
        setError(response.status === 409 ? 'This order has already progressed beyond cancellation.' : 'Couldn’t cancel the order. Please try again.');
        if (response.status === 409) router.refresh();
      }
    } catch { setError('Connection interrupted. Please try again.'); }
    finally {
      cancelling.current = false;
      setBusy(false);
    }
  }

  return (
    <article className={`${styles.card} ${styles.activeOrder}`}>
      <div className={styles.row}>
        <div><h3><Link href={`/orders/${order.id}`}>{order.restaurantName}</Link></h3>
          <OrderMeta id={order.id} at={order.placedAt} city={restaurant?.city} /></div>
        <div className={styles.actions}>
          <StatusBadge status={order.status} /><span className="tabular-nums">ETA {order.etaRemainingMinutes} min</span>
        </div>
      </div>
      <div className={styles.row}>
        <span>{order.itemCount} {order.itemCount === 1 ? 'item' : 'items'}</span>
        <strong className={`${styles.amount} tabular-nums`}>{money(order.total)}</strong>
      </div>
      <div className={`${styles.row} ${styles.activeFooter}`}>
        <span className={styles.meta}>Order-time safety details unavailable</span>
        <div className={styles.actions}>
          {canCancelOrder(order.status) && <button type="button" className={styles.secondary} disabled={busy} onClick={cancel}>
            {busy ? 'Cancelling…' : 'Cancel'}
          </button>}
          <Link className={styles.primary} href={`/orders/${order.id}`}>Track live →</Link>
        </div>
      </div>
      {error && <p className={styles.problem} role="alert">{error}</p>}
    </article>
  );
}

export default function OrderList({ orders }: { orders: Entry[] }) {
  const [loadedOrders, setLoadedOrders] = useState(orders);
  const [loadError, setLoadError] = useState('');
  useEffect(() => {
    setLoadedOrders(orders);
    setLoadError('');
    const controller = new AbortController();
    fetch('/api/orders', { cache: 'no-store', signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error('Couldn’t refresh orders.');
        const result = await response.json() as { orders: Entry[] };
        if (!controller.signal.aborted) setLoadedOrders(result.orders);
      }).catch(() => { if (!controller.signal.aborted) setLoadError('Couldn’t refresh orders. Showing the last loaded list.'); });
    return () => controller.abort();
  }, [orders]);
  const [filter, setFilter] = useState<typeof filters[number]>('All');
  const [cancelled, setCancelled] = useState<string[]>([]);
  const current = loadedOrders.map((order): Entry => cancelled.includes(order.id) ? { ...order, status: 'CANCELLED' } : order);
  const active = current.filter(({ status }) => !terminal(status));
  const past = current.filter(({ status }) => terminal(status));
  const showActive = filter !== 'Past' && active.length > 0;
  const showPast = filter !== 'Active' && past.length > 0;

  return (
    <section className={styles.page} aria-labelledby="orders-title">
      <header className={`${styles.row} ${styles.listHeader}`}>
        {loadError && <p role="alert">{loadError}</p>}
        <div className={styles.titleGroup}>
          <h1 id="orders-title">Your orders</h1>
          <span className={`${styles.meta} tabular-nums`} role="status">{active.length} active · {past.length} past</span>
        </div>
        <div className={styles.filters} role="group" aria-label="Filter orders">
          {filters.map((value) => <button key={value} type="button" aria-pressed={filter === value} onClick={() => setFilter(value)}>{value}</button>)}
        </div>
      </header>
      {showActive && <section aria-labelledby="active-orders">
        <h2 className={`${styles.sectionLabel} tabular-nums`} id="active-orders">Active now</h2>
        <div className={styles.activeList}>
          {active.map((order) => <ActiveOrder key={order.id} order={order} onCancelled={(id) => setCancelled((ids) => [...ids, id])} />)}
        </div>
      </section>}
      {showPast && <section aria-labelledby="past-orders">
        <h2 className={`${styles.sectionLabel} tabular-nums`} id="past-orders">Past orders</h2>
        <ul className={`${styles.card} ${styles.pastList}`}>
          {past.map((order) => <li key={order.id} className={styles.row}>
            <div>
              <h3><Link href={`/orders/${order.id}`}>{order.restaurantName}</Link></h3>
              <OrderMeta id={order.id} at={order.placedAt} />
              <span className={styles.meta}>{order.itemCount} {order.itemCount === 1 ? 'item' : 'items'}</span>
            </div>
            <div className={styles.actions}>
              <strong className="tabular-nums">{money(order.total)}</strong>
              <StatusBadge status={order.status} />
              <Link className={styles.secondary} href={`/orders/${order.id}`}>{order.status === 'CANCELLED' ? 'View details' : 'View receipt'}</Link>
              {order.status === 'DELIVERED' && <Link className={styles.secondary} href="/chat">Reorder</Link>}
            </div>
          </li>)}
        </ul>
      </section>}
      {!showActive && !showPast && <div className={`${styles.card} ${styles.empty}`}>
        <p>{!orders.length ? 'Your order history is empty.' : filter === 'Active' ? 'No active orders.' : 'No past orders.'}</p>
        <Link className={styles.secondary} href="/chat">Find something to eat</Link>
      </div>}
    </section>
  );
}
