'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import type { getOrder } from '@/services/orders';

type Order = Omit<Awaited<ReturnType<typeof getOrder>>, 'placedAt' | 'timeline'> & {
  placedAt: string;
  timeline: Array<{ status: string; at: string }>;
};
const stages = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'];
const money = (value: number) => `₹${value.toLocaleString('en-IN')}`;
const terminal = (status: string) => status === 'DELIVERED' || status === 'CANCELLED';

export default function OrderTrackerClient({ initial }: { initial: Order }) {
  const [order, setOrder] = useState(initial);
  const [connection, setConnection] = useState('Connecting to live updates…');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const source = useRef<EventSource | null>(null);
  useEffect(() => {
    if (terminal(order.status)) return;
    const stream = new EventSource(`/api/orders/${initial.id}/events`);
    source.current = stream;
    stream.onopen = () => setConnection('Live updates connected');
    stream.onerror = () => setConnection('Connection interrupted. Reconnecting…');
    stream.addEventListener('order', (event) => {
      try {
        const next = JSON.parse(event.data) as Order;
        setOrder((previous) => terminal(previous.status) ? previous : next);
        if (terminal(next.status)) stream.close();
      } catch { setConnection('Couldn’t read an update. Waiting for the next update…'); }
    });
    return () => { stream.close(); source.current = null; };
  }, [initial.id, order.status]);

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
      source.current?.close();
      setOrder(await response.json() as Order);
    } catch { setError('Connection interrupted. Please try again.'); }
    finally { setBusy(false); }
  }
  return <section>
    <Link href="/orders">← Your orders</Link>
    <h1 style={{ marginTop: 20 }}>Order tracker</h1>
    <p style={{ overflowWrap: 'anywhere' }}>Order {order.id}</p>
    <p role="status">{terminal(order.status) ? order.status : connection}</p>
    {order.status === 'CANCELLED' ? <p className="notice">This order was cancelled.</p> :
      <ol aria-label="Delivery progress" style={{ display: 'flex', flexWrap: 'wrap', gap: 24, padding: 24 }}>
        {stages.map((stage, index) => <li key={stage} aria-current={stage === order.status ? 'step' : undefined}
          style={{ color: index <= stages.indexOf(order.status) ? 'var(--accent)' : 'var(--muted)' }}>
          {stage.replaceAll('_', ' ')}{stage === order.status && ' — current'}
        </li>)}
      </ol>}
    <div className="form-panel">
      <h2>Order receipt</h2>
      {order.items.map((item) => <p key={item.id}>{item.quantity} × {item.name} · {money(item.unitPrice)} each · {money(item.quantity * item.unitPrice)}</p>)}
      <p><strong>Total {money(order.total)}</strong></p>
      <p>Deliver to {order.address}</p>
      <p>Remaining ETA {order.etaRemainingMinutes} min · Original estimate {order.promisedEta} min</p>
      <h2>Timeline</h2>
      <ul>{order.timeline.map((event) => <li key={event.status}>
        {event.status.replaceAll('_', ' ')} · <time dateTime={event.at}>{new Date(event.at).toLocaleString()}</time>
      </li>)}</ul>
      {error && <p role="alert" className="notice error">{error}</p>}
      {(order.status === 'PLACED' || order.status === 'ACCEPTED') &&
        <button className="button secondary" disabled={busy} onClick={cancel}>{busy ? 'Cancelling…' : 'Cancel Order'}</button>}
    </div>
  </section>;
}
