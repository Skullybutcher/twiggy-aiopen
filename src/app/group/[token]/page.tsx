import type { Metadata } from 'next';
import GroupCartGuest from './GroupCartGuest';

export const metadata: Metadata = {
  title: 'Group cart',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

export default async function GroupPage({ params }: { params: Promise<{ token: string }> }) {
  return <GroupCartGuest token={(await params).token} />;
}
