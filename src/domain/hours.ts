/** The availability flag governs ordering. The optional arguments preserve existing callers. */
export function isRestaurantOpen(
  isOpenFlag: boolean | null | undefined,
  _openHours?: string | null,
  _now?: Date,
): boolean {
  return isOpenFlag === true;
}

/** Fixed IST offset; UTC getters keep the usual-hours check independent of host timezone. */
function isWithinUsualHours(openHours: string | null | undefined, now: Date): boolean {
  if (typeof openHours !== 'string') return false;
  const match = /^([01]\d|2[0-3]):([0-5]\d)-([01]\d|2[0-3]):([0-5]\d)$/.exec(openHours);
  // JS's $ may match before a final newline: require the entire string as well.
  if (!match || match[0] !== openHours || !Number.isFinite(now.getTime())) return false;
  const start = Number(match[1]) * 60 + Number(match[2]);
  const end = Number(match[3]) * 60 + Number(match[4]);
  if (start === end) return false;
  const nowMin = (now.getUTCHours() * 60 + now.getUTCMinutes() + 330) % 1440;
  return start < end ? start <= nowMin && nowMin < end : nowMin >= start || nowMin < end;
}

export function getHoursWarning(
  isOpenFlag: boolean | null | undefined,
  openHours: string | null | undefined,
  now: Date = new Date(),
): string | null {
  if (!isRestaurantOpen(isOpenFlag) || isWithinUsualHours(openHours, now)) return null;
  return `Outside usual hours (${openHours} IST)`;
}
