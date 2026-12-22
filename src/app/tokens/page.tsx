import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import TokensClient from '@/components/tokens/TokensClient';
import { getSessionUser } from '@/services/auth';

export default async function TokensPage() {
  const user = await getSessionUser(new Request('http://localhost/tokens', { headers: await headers() }));
  if (!user) redirect('/login');
  return <TokensClient />;
}
