export function getIstMealSlot(date = new Date()) {
  const hour = new Date(date.getTime() + 330 * 60_000).getUTCHours();
  if (hour < 6 || hour >= 23) return { slot: 'late_night', label: 'late-night bite', keywords: ['roll', 'sandwich', 'noodles'] };
  if (hour < 11) return { slot: 'breakfast', label: 'breakfast', keywords: ['idli', 'dosa', 'poha'] };
  if (hour < 16) return { slot: 'lunch', label: 'lunch', keywords: ['thali', 'rice', 'dal'] };
  if (hour < 19) return { slot: 'evening_snacks', label: 'evening snacks', keywords: ['chaat', 'samosa', 'pakora'] };
  return { slot: 'dinner', label: 'dinner', keywords: ['biryani', 'curry', 'roti'] };
}
