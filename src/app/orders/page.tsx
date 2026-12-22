import Link from 'next/link';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { getSessionUser } from '@/services/auth';
import { listOrders } from '@/services/orders';

export default async function OrdersPage() {
  const user = await getSessionUser(new Request('http://localhost/orders', { headers: await headers() }));
  if (!user) redirect('/login');
  const { orders } = await listOrders(user.userId);
  return <section>
    <h1>Your orders</h1>
    {!orders.length && <p>Your order history is empty. <Link href="/chat">Find something to eat</Link></p>}
    <div style={{ display: 'grid', gap: 16 }}>
      {orders.map((order) => <article className="form-panel" key={order.id}>
        <h2><Link href={`/orders/${order.id}`}>{order.restaurantName}</Link></h2>
        <p><strong>{order.status.replaceAll('_', ' ')}</strong> · ₹{order.total.toLocaleString('en-IN')} · {order.itemCount} items</p>
        <time dateTime={order.placedAt.toISOString()}>{order.placedAt.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST</time>
      </article>)}
    </div>
  </section>;
}
