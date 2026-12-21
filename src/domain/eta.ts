export interface Coordinates { lat: number; lng: number }

const EARTH_RADIUS_KM = 6371;
const radians = (degrees: number) => degrees * Math.PI / 180;

function validateCoordinates(point: Coordinates): void {
  if (!Number.isFinite(point.lat) || point.lat < -90 || point.lat > 90 ||
      !Number.isFinite(point.lng) || point.lng < -180 || point.lng > 180) {
    throw new RangeError('Coordinates must be finite latitude/longitude within valid ranges');
  }
}

function validatePrepMinutes(value: number): void {
  if (!Number.isSafeInteger(value) || value <= 0) throw new RangeError('Preparation time must be a positive safe integer');
}

/** Great-circle distance using a spherical Earth with mean radius 6,371 km. */
export function haversineDistanceKm(a: Coordinates, b: Coordinates): number {
  validateCoordinates(a); validateCoordinates(b);
  // Equivalent coordinates at the date line or poles are exactly the same point.
  // Return zero explicitly so rounding noise cannot ceil into a minute of travel.
  if (a.lat === b.lat && (a.lng === b.lng || Math.abs(a.lng - b.lng) === 360 || Math.abs(a.lat) === 90)) return 0;
  const latDifference = radians(b.lat - a.lat);
  const lngDifference = radians(b.lng - a.lng);
  const haversine = Math.sin(latDifference / 2) ** 2 +
    Math.cos(radians(a.lat)) * Math.cos(radians(b.lat)) * Math.sin(lngDifference / 2) ** 2;
  // Floating-point rounding near antipodes can otherwise put sqrt outside [0, 1].
  const bounded = Math.min(1, Math.max(0, haversine));
  return 2 * EARTH_RADIUS_KM * Math.atan2(Math.sqrt(bounded), Math.sqrt(1 - bounded));
}

export function calculateEtaMinutes({ prepMinutes, from, to, speedKmh = 20 }: {
  prepMinutes: number; from: Coordinates; to: Coordinates; speedKmh?: number;
}): { distanceKm: number; travelMinutes: number; etaMinutes: number } {
  validatePrepMinutes(prepMinutes);
  if (!Number.isFinite(speedKmh) || speedKmh <= 0) throw new RangeError('Speed must be finite and positive');
  const distanceKm = haversineDistanceKm(from, to);
  const travelMinutes = Math.ceil(distanceKm / speedKmh * 60);
  const etaMinutes = prepMinutes + travelMinutes;
  if (!Number.isSafeInteger(travelMinutes) || !Number.isSafeInteger(etaMinutes)) {
    throw new RangeError('ETA exceeds the safe integer range');
  }
  return { distanceKm, travelMinutes, etaMinutes };
}

export function cartPrepMinutes(prepTimes: readonly number[]): number {
  return prepTimes.reduce((maximum, minutes) => {
    validatePrepMinutes(minutes);
    return Math.max(maximum, minutes);
  }, 0);
}
