export function extractCuisines(rows: { cuisine: string }[]) {
  const names = new Set(rows.map(({ cuisine }) => cuisine.trim().toLowerCase()).filter(Boolean));
  return [...names].sort((a, b) => a.localeCompare(b, 'en'))
    .map(name => name.replace(/\b[a-z]/g, letter => letter.toUpperCase()));
}
