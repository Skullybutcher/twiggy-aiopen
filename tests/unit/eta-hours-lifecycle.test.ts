import { describe, expect, it } from 'vitest';
import { calculateEtaMinutes, cartPrepMinutes, haversineDistanceKm } from '@/domain/eta';
import { getHoursWarning, isRestaurantOpen } from '@/domain/hours';
import { canCancelOrder, deriveOrderProgress } from '@/domain/lifecycle';
import type { OrderStatus } from '@/domain/lifecycle';

const origin = { lat: 0, lng: 0 };

describe('distance and ETA', () => {
  it('matches known distances and is symmetric', () => {
    expect(haversineDistanceKm(origin, { lat: 0, lng: 1 })).toBeCloseTo(111.1949266, 5);
    const london = { lat: 51.5074, lng: -0.1278 };
    const newYork = { lat: 40.7128, lng: -74.006 };
    expect(haversineDistanceKm(london, newYork)).toBeCloseTo(5570.222, 2);
    expect(haversineDistanceKm(london, newYork)).toBeCloseTo(haversineDistanceKm(newYork, london), 10);
  });
  it('calculates default and custom-speed travel with ceiling', () => {
    const result = calculateEtaMinutes({ prepMinutes: 15, from: origin, to: { lat: 0, lng: 1 } });
    expect(result.distanceKm).toBeCloseTo(111.1949266, 5);
    expect(result.travelMinutes).toBe(334);
    expect(result.etaMinutes).toBe(349);
    const faster = calculateEtaMinutes({ prepMinutes: 15, from: origin, to: { lat: 0, lng: 1 }, speedKmh: 40 });
    expect(faster.travelMinutes).toBe(167); expect(faster.etaMinutes).toBe(182);
  });
  it('returns zero travel at the same point and handles antipodes and the date line', () => {
    expect(calculateEtaMinutes({ prepMinutes: 10, from: origin, to: origin })).toEqual({ distanceKm: 0, travelMinutes: 0, etaMinutes: 10 });
    expect(haversineDistanceKm(origin, { lat: 0, lng: 180 })).toBeCloseTo(20015.0868, 3);
    expect(haversineDistanceKm({ lat: 0, lng: 179.9 }, { lat: 0, lng: -179.9 })).toBeCloseTo(22.23899, 4);
  });
  it('avoids phantom travel for equivalent coordinates at poles and the date line', () => {
    for (const [from, to] of [
      [{ lat: 0, lng: 180 }, { lat: 0, lng: -180 }],
      [{ lat: 90, lng: 10 }, { lat: 90, lng: 100 }],
      [{ lat: -90, lng: 10 }, { lat: -90, lng: 100 }],
    ]) {
      expect(calculateEtaMinutes({ prepMinutes: 10, from, to })).toEqual({ distanceKm: 0, travelMinutes: 0, etaMinutes: 10 });
    }
  });
  it('takes max preparation time without modifying the input', () => {
    const times = [12, 25, 18]; expect(cartPrepMinutes(times)).toBe(25); expect(times).toEqual([12, 25, 18]);
    expect(cartPrepMinutes([])).toBe(0);
  });
  for (const coordinate of [{ lat: NaN, lng: 0 }, { lat: 0, lng: Infinity }, { lat: 91, lng: 0 }, { lat: 0, lng: -181 }]) {
    it(`rejects invalid coordinates ${JSON.stringify(coordinate)}`, () => {
      expect(() => haversineDistanceKm(coordinate, origin)).toThrow(RangeError);
      expect(() => haversineDistanceKm(origin, coordinate)).toThrow(RangeError);
    });
  }
  for (const prepMinutes of [0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    it(`rejects invalid preparation time ${prepMinutes}`, () => {
      expect(() => calculateEtaMinutes({ prepMinutes, from: origin, to: origin })).toThrow(RangeError);
      expect(() => cartPrepMinutes([10, prepMinutes])).toThrow(RangeError);
    });
  }
  for (const speedKmh of [0, -1, NaN, Infinity]) {
    it(`rejects invalid speed ${speedKmh}`, () => {
      expect(() => calculateEtaMinutes({ prepMinutes: 10, from: origin, to: origin, speedKmh })).toThrow(RangeError);
    });
  }
  it('accepts fractional positive speeds but rejects arithmetic overflow', () => {
    expect(calculateEtaMinutes({ prepMinutes: 10, from: origin, to: origin, speedKmh: 0.5 }).etaMinutes).toBe(10);
    expect(() => calculateEtaMinutes({ prepMinutes: 10, from: origin, to: { lat: 1, lng: 1 }, speedKmh: Number.MIN_VALUE })).toThrow(RangeError);
  });
});

describe('restaurant availability and usual IST hours', () => {
  const ist = (time: string) => new Date(`2026-12-22T${time}:00+05:30`);
  for (const flag of [false, null, undefined]) {
    it(`is closed for flag=${flag} without a schedule warning`, () => {
      expect(isRestaurantOpen(flag, '10:00-23:00', ist('12:00'))).toBe(false);
      expect(getHoursWarning(flag, '10:00-23:00', ist('12:00'))).toBeNull();
    });
  }
  it('accepts orders outside usual hours when the flag is true', () => {
    expect(isRestaurantOpen(true)).toBe(true);
    expect(isRestaurantOpen(true, '18:00-02:00', ist('14:00'))).toBe(true);
    expect(getHoursWarning(true, '18:00-02:00', ist('14:00'))).toBe('Outside usual hours (18:00-02:00 IST)');
    expect(getHoursWarning(true, '18:00-02:00', ist('21:00'))).toBeNull();
  });
  for (const hours of [undefined, null, '', ' ', '9:00-23:00', '24:00-02:00', '10:60-23:00', '10:00-23:60', '10:00 -23:00', '10:00-23:00\n', '10:00-23:00 extra', 'always', '10:00-23:00,00:00-02:00']) {
    it(`warns about malformed hours ${JSON.stringify(hours)} without closing the restaurant`, () => {
      expect(isRestaurantOpen(true, hours, ist('12:00'))).toBe(true);
      expect(getHoursWarning(true, hours, ist('12:00'))).toBe(`Outside usual hours (${hours} IST)`);
    });
  }
  for (const [time, within] of [['09:59', false], ['10:00', true], ['22:59', true], ['23:00', false]] as const) {
    it(`same-day window at ${time} IST`, () => {
      expect(getHoursWarning(true, '10:00-23:00', ist(time))).toBe(within ? null : 'Outside usual hours (10:00-23:00 IST)');
    });
  }
  for (const [time, within] of [['17:59', false], ['18:00', true], ['23:30', true], ['00:00', true], ['01:30', true], ['01:59', true], ['02:00', false]] as const) {
    it(`overnight window at ${time} IST`, () => {
      expect(getHoursWarning(true, '18:00-02:00', ist(time))).toBe(within ? null : 'Outside usual hours (18:00-02:00 IST)');
    });
  }
  it('uses UTC+05:30 across date boundaries, independently of the host timezone', () => {
    expect(getHoursWarning(true, '18:00-02:00', new Date('2026-12-21T20:29:00Z'))).toBeNull();
    expect(getHoursWarning(true, '18:00-02:00', new Date('2026-12-21T20:30:00Z'))).toBe('Outside usual hours (18:00-02:00 IST)');
    expect(getHoursWarning(true, '23:00-23:59', new Date('1969-12-31T18:00:00Z'))).toBeNull();
  });
  it('warns for equal endpoints and invalid dates, without modifying now', () => {
    const now = ist('12:00'); const timestamp = now.getTime();
    expect(getHoursWarning(true, '00:00-00:00', now)).toBe('Outside usual hours (00:00-00:00 IST)');
    expect(getHoursWarning(true, '10:00-23:00', new Date(NaN))).toBe('Outside usual hours (10:00-23:00 IST)');
    expect(now.getTime()).toBe(timestamp);
  });
});

describe('order lifecycle', () => {
  const placedAt = new Date('2026-12-21T10:00:00Z');
  const at = (seconds: number) => new Date(placedAt.getTime() + seconds * 1000);
  for (const status of ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED'] as const) {
    it(`cancellation policy for ${status}`, () => expect(canCancelOrder(status)).toBe(status === 'PLACED' || status === 'ACCEPTED'));
  }
  for (const simSpeed of [1, 60]) {
    it(`advances at exact stage boundaries at simSpeed=${simSpeed}`, () => {
      const timeline = [
        ['PLACED', 0], ['ACCEPTED', 60], ['PREPARING', 180], ['OUT_FOR_DELIVERY', 600], ['DELIVERED', 1200],
      ] as const;
      let persistedStatus: OrderStatus = 'PLACED';
      for (const [status, seconds] of timeline) {
        const now = at(seconds / simSpeed);
        const result = deriveOrderProgress({ placedAt, persistedStatus, now, simSpeed });
        expect(result.status).toBe(status);
        expect(result.missedEvents).toEqual(status === 'PLACED' ? [] : [{ status, at: now }]);
        expect(result.etaRemainingMinutes).toBe(Math.ceil((1200 - seconds) / simSpeed / 60));
        persistedStatus = result.status;
      }
    });
    it(`does not advance one millisecond before a stage at speed=${simSpeed}`, () => {
      for (const [persistedStatus, seconds] of [['PLACED', 60], ['ACCEPTED', 180], ['PREPARING', 600], ['OUT_FOR_DELIVERY', 1200]] as const) {
        const result = deriveOrderProgress({ placedAt, persistedStatus, now: new Date(at(seconds / simSpeed).getTime() - 1), simSpeed });
        expect(result.status).toBe(persistedStatus); expect(result.missedEvents).toEqual([]);
      }
    });
    it(`returns every missed event in chronological order at speed=${simSpeed}`, () => {
      const result = deriveOrderProgress({ placedAt, persistedStatus: 'PLACED', now: at(600 / simSpeed), simSpeed });
      expect(result).toEqual({ status: 'OUT_FOR_DELIVERY', missedEvents: [
        { status: 'ACCEPTED', at: at(60 / simSpeed) }, { status: 'PREPARING', at: at(180 / simSpeed) }, { status: 'OUT_FOR_DELIVERY', at: at(600 / simSpeed) },
      ], etaRemainingMinutes: Math.ceil(600 / simSpeed / 60) });
    });
  }
  it('omits already persisted stages and includes delivery when overdue', () => {
    const result = deriveOrderProgress({ placedAt, persistedStatus: 'PREPARING', now: at(1500) });
    expect(result).toEqual({ status: 'DELIVERED', missedEvents: [
      { status: 'OUT_FOR_DELIVERY', at: at(600) }, { status: 'DELIVERED', at: at(1200) },
    ], etaRemainingMinutes: 0 });
  });
  for (const persistedStatus of ['CANCELLED', 'DELIVERED'] as const) {
    it(`keeps terminal status ${persistedStatus}`, () => {
      expect(deriveOrderProgress({ placedAt, persistedStatus, now: at(86400) })).toEqual({ status: persistedStatus, missedEvents: [], etaRemainingMinutes: 0 });
    });
  }
  it('does not regress persisted progress or mutate dates', () => {
    const now = at(-60); const before = [placedAt.getTime(), now.getTime()];
    const input = { placedAt, persistedStatus: 'PREPARING' as const, now };
    expect(deriveOrderProgress(input)).toEqual({ status: 'PREPARING', missedEvents: [], etaRemainingMinutes: 21 });
    expect(deriveOrderProgress(input)).toEqual(deriveOrderProgress(input));
    expect([placedAt.getTime(), now.getTime()]).toEqual(before);
  });
  for (const simSpeed of [0, -1, NaN, Infinity]) {
    it(`rejects invalid simSpeed=${simSpeed}`, () => {
      expect(() => deriveOrderProgress({ placedAt, persistedStatus: 'PLACED', now: at(0), simSpeed })).toThrow(RangeError);
    });
  }
  it('rejects invalid dates and unrepresentable schedules', () => {
    expect(() => deriveOrderProgress({ placedAt: new Date(NaN), persistedStatus: 'PLACED', now: at(0) })).toThrow(RangeError);
    expect(() => deriveOrderProgress({ placedAt, persistedStatus: 'PLACED', now: new Date(NaN) })).toThrow(RangeError);
    expect(() => deriveOrderProgress({ placedAt, persistedStatus: 'PLACED', now: at(0), simSpeed: Number.MIN_VALUE })).toThrow(RangeError);
  });
});
