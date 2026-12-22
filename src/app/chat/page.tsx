import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import GenieChatClient from '@/components/chat/GenieChatClient';
import { getSessionUser } from '@/services/auth';

export const metadata: Metadata = { title: 'Chat' };

export default async function ChatPage() {
  const incoming = await headers();
  const user = await getSessionUser(new Request('http://localhost/chat', {
    headers: { cookie: incoming.get('cookie') ?? '' },
  }));
  if (!user) redirect('/login');
  return <GenieChatClient />;
}
