import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import RestaurantBrowseClient from '@/components/restaurants/RestaurantBrowseClient';
import { getSessionUser } from '@/services/auth';

export default async function RestaurantsPage() {
  const user = await getSessionUser(new Request('http://localhost/restaurants', { headers: await headers() }));
  if (!user) redirect('/login');
  return <RestaurantBrowseClient />;
}
