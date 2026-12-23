import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import ProfileClient from '@/components/profile/ProfileClient';
import { getSessionUser } from '@/services/auth';

export default async function ProfilePage() {
  const user = await getSessionUser(new Request('http://localhost/profile', { headers: await headers() }));
  if (!user) redirect('/login');
  return <ProfileClient email={user.email} />;
}
