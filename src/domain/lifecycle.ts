export const ORDER_PROGRESSION = Object.freeze([
  'PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED',
] as const);
export type OrderStatus = typeof ORDER_PROGRESSION[number] | 'CANCELLED';
export interface OrderProgress {
  status: OrderStatus;
  missedEvents: Array<{ status: OrderStatus; at: Date }>;
  etaRemainingMinutes: number;
}

const stages = [
  { status: 'ACCEPTED', seconds: 60 },
  { status: 'PREPARING', seconds: 180 },
  { status: 'OUT_FOR_DELIVERY', seconds: 600 },
  { status: 'DELIVERED', seconds: 1200 },
] as const;

export function canCancelOrder(status: OrderStatus): boolean {
  return status === 'PLACED' || status === 'ACCEPTED';
}

export function deriveOrderProgress({ placedAt, persistedStatus, now = new Date(), simSpeed = 1 }: {
  placedAt: Date; persistedStatus: OrderStatus; now?: Date; simSpeed?: number;
}): OrderProgress {
  if (!Number.isFinite(simSpeed) || simSpeed <= 0) throw new RangeError('Simulation speed must be finite and positive');
  if (persistedStatus === 'CANCELLED' || persistedStatus === 'DELIVERED') {
    return { status: persistedStatus, missedEvents: [], etaRemainingMinutes: 0 };
  }
  const placedMs = placedAt.getTime();
  const nowMs = now.getTime();
  if (!Number.isFinite(placedMs) || !Number.isFinite(nowMs)) throw new RangeError('Order timestamps must be valid dates');
  const persistedIndex = ORDER_PROGRESSION.indexOf(persistedStatus);
  if (persistedIndex < 0) throw new TypeError('Unknown order status');

  const scheduled = stages.map((stage) => {
    const at = new Date(placedMs + stage.seconds * 1000 / simSpeed);
    if (!Number.isFinite(at.getTime())) throw new RangeError('Scheduled timestamp exceeds the Date range');
    return { status: stage.status, at };
  });
  const missedEvents = scheduled.filter((event, index) => index + 1 > persistedIndex && event.at.getTime() <= nowMs);
  const status = missedEvents.length ? missedEvents[missedEvents.length - 1].status : persistedStatus;
  const deliveryAt = scheduled[scheduled.length - 1].at.getTime();
  // Round up: any remaining fraction of a minute is reported as one minute.
  const etaRemainingMinutes = status === 'DELIVERED' ? 0 : Math.max(0, Math.ceil((deliveryAt - nowMs) / 60000));
  return { status, missedEvents, etaRemainingMinutes };
}
