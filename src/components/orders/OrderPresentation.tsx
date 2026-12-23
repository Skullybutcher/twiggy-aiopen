'use client';

import { useEffect, useState } from 'react';
import type { OrderStatus } from '@/domain/lifecycle';
import styles from './orders.module.css';

export const money = (value: number) => `₹${value.toLocaleString('en-IN')}`;
export const terminal = (status: OrderStatus) => status === 'DELIVERED' || status === 'CANCELLED';
export const orderDate = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
export const orderTime = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

export const statusLabels: Record<OrderStatus, string> = {
  PLACED: 'Order placed',
  ACCEPTED: 'Accepted by kitchen',
  PREPARING: 'Preparing your order',
  OUT_FOR_DELIVERY: 'Out for delivery',
  DELIVERED: 'Order delivered',
  CANCELLED: 'Order cancelled',
};

export function StatusBadge({ status }: { status: OrderStatus }) {
  return <span className={`${styles.badge} tabular-nums`} data-status={status}>{status.replaceAll('_', ' ')}</span>;
}

export function OrderMeta({ id, at, city, fullId = false }: { id: string; at: string; city?: string; fullId?: boolean }) {
  return <p className={`${styles.meta} tabular-nums`}>
    <span>Order <span title={id}>#{fullId ? id : id.slice(0, 8).toUpperCase()}</span></span>
    <span aria-hidden="true"> · </span><time dateTime={at}>{orderDate.format(new Date(at))} IST</time>
    {city && <> <span aria-hidden="true">·</span> {city}</>}
  </p>;
}

export function useOrderRestaurant(id: string) {
  const [restaurant, setRestaurant] = useState<{ id: string; name: string; city: string } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/restaurants/${encodeURIComponent(id)}/menu`, { cache: 'no-store', signal: controller.signal })
      .then((response) => response.ok ? response.json() : null)
      .then((menu) => {
        if (!controller.signal.aborted && menu?.restaurant?.id === id) setRestaurant(menu.restaurant);
      })
      .catch(() => { /* The order remains available if catalogue metadata cannot be loaded. */ });
    return () => controller.abort();
  }, [id]);

  return restaurant?.id === id ? restaurant : null;
}
