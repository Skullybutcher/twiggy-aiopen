import { canCancelOrder } from '@/domain/lifecycle';
import { getOrder, getOrderRequestUser, orderErrorResponse } from '@/services/orders';

export const runtime = 'nodejs';
export const maxDuration = 60;

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const userId = await getOrderRequestUser(request);
    if (!userId) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    const { id } = await context.params;
    let current = await getOrder(userId, id);
    const encoder = new TextEncoder();
    let cleanup = () => {};
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        let stopped = false;
        let poll: ReturnType<typeof setTimeout> | undefined;
        let deadline: ReturnType<typeof setTimeout> | undefined;
        const close = () => {
          if (stopped) return;
          cleanup();
          controller.close();
        };
        cleanup = () => {
          stopped = true;
          clearTimeout(poll);
          clearTimeout(deadline);
          request.signal.removeEventListener('abort', close);
        };
        const emit = () => controller.enqueue(encoder.encode(`event: order\ndata: ${JSON.stringify({
          ...current, canCancel: canCancelOrder(current.status),
        })}\n\n`));
        const terminal = () => current.status === 'DELIVERED' || current.status === 'CANCELLED';
        async function tick() {
          try {
            const next = await getOrder(userId!, id);
            if (stopped) return;
            const changed = next.status !== current.status || next.etaRemainingMinutes !== current.etaRemainingMinutes;
            current = next;
            if (changed) emit();
            if (terminal()) close();
            else poll = setTimeout(tick, 3000);
          } catch { close(); }
        }
        request.signal.addEventListener('abort', close, { once: true });
        if (request.signal.aborted) { close(); return; }
        emit();
        if (terminal()) close();
        else {
          deadline = setTimeout(close, 50000);
          poll = setTimeout(tick, 3000);
        }
      },
      cancel() { cleanup(); },
    });
    return new Response(body, { headers: { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' } });
  } catch (error) { return orderErrorResponse(error); }
}
