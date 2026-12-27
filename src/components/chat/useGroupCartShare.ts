import { useEffect, useRef, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import type { CartSnapshot } from './LiveCartPanel';

type Invite = { token: string; href: string; expiresAt: string };

export function useGroupCartShare(sessionId: string | undefined, cartReady: boolean, busy: boolean,
  setCart: Dispatch<SetStateAction<CartSnapshot | null>>) {
  const [invite, setInvite] = useState<Invite | null>(null);
  const [working, setWorking] = useState(false);
  const [feedback, setFeedback] = useState('');
  const active = useRef(false);
  const hydrated = useRef<string | undefined>(undefined);

  useEffect(() => {
    if (!sessionId || !cartReady || busy || (!invite && hydrated.current === sessionId)) return;
    const controller = new AbortController();
    let timer: number;
    async function refresh() {
      try {
        if (invite) {
          const status = await fetch(`/api/group/${invite.token}?cart=1`, { signal: controller.signal, cache: 'no-store' });
          if (status.status === 404 || status.status === 410) {
            setInvite(previous => previous?.token === invite.token ? null : previous);
            setFeedback('Group link closed.');
          }
        }
        const response = await fetch('/api/cart', { signal: controller.signal, cache: 'no-store' });
        if (!response.ok) return;
        const fresh: CartSnapshot = await response.json();
        if (!controller.signal.aborted) {
          hydrated.current = sessionId;
          setCart(previous => (previous?.version ?? 0) <= (fresh.version ?? 0) ? fresh : previous);
        }
      } catch {
        // Keep the most recent cart during a transient polling error.
      } finally {
        if (invite && !controller.signal.aborted) timer = window.setTimeout(refresh, 4000);
      }
    }
    void refresh();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [invite, sessionId, cartReady, busy, setCart]);

  async function copy(link: Invite) {
    try {
      await navigator.clipboard.writeText(link.href);
      setFeedback('Group link copied.');
    } catch {
      setFeedback('Copy the link from the field below.');
    }
  }

  async function update(close = false) {
    if (active.current) return;
    active.current = true;
    setWorking(true);
    setFeedback('');
    try {
      const response = await fetch(close && invite ? `/api/group/${invite.token}` : '/api/group',
        { method: close ? 'DELETE' : 'POST' });
      if (!response.ok && !(close && response.status === 404)) {
        const body = await response.json().catch(() => null);
        throw new Error(typeof body?.error === 'string' ? body.error : 'Group link request failed.');
      }
      if (close) {
        setInvite(null);
        setFeedback('Group link closed.');
      } else {
        const { token, expiresAt, sharePath }: Omit<Invite, 'href'> & { sharePath: string } = await response.json();
        const link = { token, expiresAt, href: new URL(sharePath, window.location.origin).href };
        setInvite(link);
        await copy(link);
      }
    } catch (cause) {
      setFeedback(cause instanceof Error ? cause.message : 'Group link request failed.');
    } finally {
      active.current = false;
      setWorking(false);
    }
  }

  return { invite, working, feedback, copy, update };
}
