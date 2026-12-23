'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ORDER_PROGRESSION } from '@/domain/lifecycle';
import type { OrderStatus } from '@/domain/lifecycle';
import type { getOrder } from '@/services/orders';

export type OrderSnapshot = Omit<Awaited<ReturnType<typeof getOrder>>, 'placedAt' | 'timeline'> & {
  placedAt: string;
  timeline: Array<{ status: OrderStatus; at: string }>;
};

export function isTerminalOrder(status: OrderStatus) {
  return status === 'DELIVERED' || status === 'CANCELLED';
}

export function useOrderEvents(orderId: string | null, initial?: OrderSnapshot, observedAt?: number) {
  const [snapshot, setSnapshot] = useState<{ order: OrderSnapshot; at: number }>();
  const [stream, setStream] = useState<{ id: string; connection: 'live' | 'reconnecting' }>();
  const source = useRef<EventSource | null>(null);
  const order = snapshot?.order.id === orderId ? snapshot.order : initial?.id === orderId ? initial : undefined;
  const terminal = Boolean(order && isTerminalOrder(order.status));

  const updateOrder = useCallback((next: OrderSnapshot) => {
    if (next.id !== orderId) return;
    const at = Date.now();
    setSnapshot((previous) => previous?.order.id === next.id && isTerminalOrder(previous.order.status)
      ? previous : { order: next, at });
    if (isTerminalOrder(next.status)) source.current?.close();
  }, [orderId]);

  useEffect(() => {
    if (!orderId || terminal) return;
    const events = new EventSource(`/api/orders/${encodeURIComponent(orderId)}/events`);
    source.current = events;
    const reconnecting = () => setStream({ id: orderId, connection: 'reconnecting' });
    events.onopen = () => setStream({ id: orderId, connection: 'live' });
    events.onerror = reconnecting;
    events.addEventListener('order', (event) => {
      try {
        const next = JSON.parse(event.data) as OrderSnapshot;
        if (next.id !== orderId || (!ORDER_PROGRESSION.includes(next.status as typeof ORDER_PROGRESSION[number]) &&
          next.status !== 'CANCELLED') || !Number.isFinite(next.etaRemainingMinutes) || !Array.isArray(next.timeline)) {
          reconnecting();
          return;
        }
        updateOrder(next);
      } catch { reconnecting(); }
    });
    return () => {
      events.close();
      source.current = null;
    };
  }, [orderId, terminal, updateOrder]);

  return {
    order, updateOrder, terminal,
    observedAt: snapshot?.order.id === orderId ? snapshot.at : observedAt,
    connection: terminal ? 'completed' : stream?.id === orderId ? stream.connection : 'connecting',
  } as const;
}
