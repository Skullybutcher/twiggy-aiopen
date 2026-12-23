import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { getSessionUser } from '@/services/auth';
import { listOrders } from '@/services/orders';
import OrderList from '@/components/orders/OrderList';

export default async function OrdersPage() {
  const user = await getSessionUser(new Request('http://localhost/orders', { headers: await headers() }));
  if (!user) redirect('/login');
  const { orders } = await listOrders(user.userId);
  return <OrderList orders={orders.map((order) => ({ ...order, placedAt: order.placedAt.toISOString() }))} />;
}
