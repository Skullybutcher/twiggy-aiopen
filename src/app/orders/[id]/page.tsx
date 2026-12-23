import { headers } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import { z } from 'zod';
import { getSessionUser } from '@/services/auth';
import { getOrder, NotFoundError } from '@/services/orders';
import OrderTrackerClient from '@/components/orders/OrderTrackerClient';

export default async function OrderPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser(new Request('http://localhost/orders', { headers: await headers() }));
  if (!user) redirect('/login');
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  try {
    const order = await getOrder(user.userId, id);
    return <OrderTrackerClient key={id} observedAt={Date.now()} initial={{
      ...order, placedAt: order.placedAt.toISOString(),
      timeline: order.timeline.map((event) => ({ ...event, at: event.at.toISOString() })),
    }} />;
  } catch (error) {
    if (error instanceof NotFoundError) notFound();
    throw error;
  }
}
