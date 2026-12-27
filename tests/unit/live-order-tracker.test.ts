import { afterEach, expect, it, vi } from 'vitest';
import { subscribeTracker } from '@/components/chat/LiveOrderTracker';

vi.mock('@/components/chat/chat.module.css', () => ({ default: {} }));
vi.mock('@/components/orders/orders.module.css', () => ({ default: {} }));

const orderId = '12345678-1234-4234-9234-123456789abc';
const initial = {
  orderId, restaurantName: 'Kitchen', status: 'PLACED', total: 200,
  updatedAt: '2026-12-21T07:00:00.000Z', itemsSummary: '1 × Rice', eta: 20,
};

class TestSource extends EventTarget {
  close = vi.fn();
  send(status: string) {
    this.dispatchEvent(new MessageEvent('order_status', { data: JSON.stringify({ ...initial, status }) }));
  }
}

afterEach(() => vi.unstubAllGlobals());

it('shares a stream across messages and closes it exactly once on delivery', () => {
  const source = new TestSource();
  const connect = vi.fn(function () { return source; });
  vi.stubGlobal('EventSource', connect);
  const first = vi.fn();
  const second = vi.fn();
  const unsubscribe = subscribeTracker(orderId, first);
  const unsubscribeAgain = subscribeTracker(orderId, second);
  expect(connect).toHaveBeenCalledTimes(1);
  source.send('PREPARING');
  expect(first).toHaveBeenCalledWith(expect.objectContaining({ status: 'PREPARING' }), false);
  expect(second).toHaveBeenCalledWith(expect.objectContaining({ status: 'PREPARING' }), false);
  unsubscribe();
  expect(source.close).not.toHaveBeenCalled();
  source.send('DELIVERED');
  expect(second).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'DELIVERED' }), false);
  unsubscribeAgain();
  expect(source.close).toHaveBeenCalledTimes(1);
});

it('closes an active stream on final unmount and ignores late frames', () => {
  const source = new TestSource();
  vi.stubGlobal('EventSource', function () { return source; });
  const update = vi.fn();
  const unsubscribe = subscribeTracker(orderId, update);
  unsubscribe();
  source.send('OUT_FOR_DELIVERY');
  expect(source.close).toHaveBeenCalledTimes(1);
  expect(update).not.toHaveBeenCalled();
});
