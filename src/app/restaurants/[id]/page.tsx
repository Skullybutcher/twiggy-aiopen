import { headers } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import RestaurantMenuClient from '@/components/restaurants/RestaurantMenuClient';
import { getSessionUser } from '@/services/auth';

export default async function RestaurantPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser(new Request('http://localhost/restaurants', { headers: await headers() }));
  if (!user) redirect('/login');
  const { id } = await params;
  if (!/^R\d{3}$/.test(id)) notFound();
  return <RestaurantMenuClient key={id} id={id} />;
}
