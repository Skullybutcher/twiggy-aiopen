'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { rupees } from '@/components/chat/LiveCartPanel';
import type { searchRestaurants } from '@/services/search';

type Results = Awaited<ReturnType<typeof searchRestaurants>>;
const cuisines = ['Biryani', 'Chinese', 'Desserts', 'Healthy', 'North Indian', 'Seafood', 'South Indian', 'Street Food'];
const emptyFilters = { q: '', cuisine: '', veg: false, maxPrice: '', minRating: '', maxEta: '', minSpice: '' };
const numberFilters = [
  { key: 'maxPrice', label: 'Max price (₹)', min: 1 },
  { key: 'minRating', label: 'Min rating', min: 0, max: 5, step: 0.1 },
  { key: 'maxEta', label: 'Max ETA (minutes)', min: 1 },
  { key: 'minSpice', label: 'Min spice', min: 1, max: 5 },
] as const;
const grid = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 255px), 1fr))', gap: 16 };

export default function RestaurantBrowseClient() {
  const [filters, setFilters] = useState(emptyFilters);
  const [cursor, setCursor] = useState<string | null>(null);
  const [results, setResults] = useState<Results | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);

  function update<Key extends keyof typeof emptyFilters>(key: Key, value: typeof emptyFilters[Key]) {
    setFilters((previous) => ({ ...previous, [key]: value }));
    setCursor(null);
    setResults(null);
    setError('');
    setLoading(true);
  }

  useEffect(() => {
    const controller = new AbortController();
    const delay = setTimeout(async () => {
      try {
        const query = new URLSearchParams();
        for (const [key, value] of Object.entries(filters)) {
          if (value === true) query.set(key, 'true');
          else if (typeof value === 'string' && value.trim()) query.set(key, value.trim());
        }
        if (cursor) query.set('cursor', cursor);
        const response = await fetch(`/api/restaurants?${query}`, { cache: 'no-store', signal: controller.signal });
        if (response.status === 401) { window.location.assign('/login'); return; }
        if (!response.ok) throw new Error(response.status === 400
          ? 'Check the filter values, or reset the filters to refresh the results.'
          : 'Restaurants are unavailable. Please try again.');
        const page: Results = await response.json();
        if (controller.signal.aborted) return;
        setResults((previous) => {
          if (!cursor || !previous) return page;
          const existing = new Set(previous.restaurants.map(({ id }) => id));
          return { ...page, restaurants: [...previous.restaurants, ...page.restaurants.filter(({ id }) => !existing.has(id))] };
        });
      } catch (cause) {
        if (!controller.signal.aborted) setError(cause instanceof Error && cause.name !== 'TypeError' ? cause.message : 'Couldn’t load restaurants. Please try again.');
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }, cursor ? 0 : 250);
    return () => { clearTimeout(delay); controller.abort(); };
  }, [filters, cursor, attempt]);

  const excluded = results ? results.excludedCounts.diet + results.excludedCounts.allergen + results.excludedCounts.unverified : 0;
  return <section>
    <h1>Restaurants</h1>
    <div className="form-panel" style={{ marginBottom: 24 }}>
      <label className="field">Search<input type="search" maxLength={120} placeholder="Dish, restaurant or cuisine"
        value={filters.q} onChange={(event) => update('q', event.target.value)} /></label>
      <div style={grid}>
        <div className="field"><label htmlFor="restaurant-cuisine">Cuisine</label>
          <select id="restaurant-cuisine" value={filters.cuisine} onChange={(event) => update('cuisine', event.target.value)}>
          <option value="">All cuisines</option>
          {cuisines.map((cuisine) => <option key={cuisine}>{cuisine}</option>)}
          </select>
        </div>
        {numberFilters.map(({ key, label, min, ...bounds }) => <label className="field" key={key}>
          {label}<input type="number" min={min} {...bounds} value={filters[key]}
            onChange={(event) => update(key, event.target.value)} />
        </label>)}
      </div>
      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
        <button type="button" className={filters.veg ? 'button' : 'button secondary'} aria-pressed={filters.veg}
          onClick={() => update('veg', !filters.veg)}>Veg only</button>
        <button type="button" className="button secondary" onClick={() => {
          setFilters({ ...emptyFilters }); setCursor(null); setResults(null); setError(''); setLoading(true);
        }}>Reset filters</button>
      </div>
    </div>
    {error && <p className="notice error" role="alert">{error} <button type="button" className="button secondary"
      onClick={() => { setError(''); setLoading(true); setAttempt((value) => value + 1); }}>Try again</button></p>}
    {excluded > 0 && <p className="hint">{excluded} dishes excluded by diet, allergen, vegetarian filters, or missing safety information.</p>}
    <div aria-busy={loading} style={{ ...grid, alignItems: 'stretch', marginTop: 12 }}>
      {results?.restaurants.map((restaurant) => <article key={restaurant.id} className="form-panel">
        <h2><Link href={`/restaurants/${restaurant.id}`}>{restaurant.name}</Link></h2>
        <p>{restaurant.cuisine} · {restaurant.city} · {restaurant.rating.toFixed(1)} ★</p>
        <p><strong style={{ color: restaurant.open ? 'var(--accent)' : '#ffe1a1' }}>{restaurant.open ? 'Open' : 'Closed'}</strong>
          {' · '}{restaurant.etaMinutes === null ? 'ETA unavailable' : `${restaurant.etaMinutes} min`} · Price band {restaurant.priceBand}</p>
        <p className="hint">Usual hours {restaurant.openHours || 'unavailable'}</p>
        <ul style={{ paddingInlineStart: 20 }}>
          {restaurant.matchingDishes.slice(0, 3).map((dish) => <li key={dish.id}>{dish.name} · {rupees(dish.price)}</li>)}
        </ul>
        <Link className="button secondary" href={`/restaurants/${restaurant.id}`} aria-label={`View menu at ${restaurant.name}`}>View menu</Link>
      </article>)}
    </div>
    {loading && <p className="loading" role="status">Loading restaurants…</p>}
    {!loading && !error && results?.restaurants.length === 0 && <p>No restaurants match these filters.</p>}
    {results?.nextCursor && !error && <button className="button secondary" type="button" style={{ marginTop: 20 }}
      disabled={loading} onClick={() => { setLoading(true); setCursor(results.nextCursor); }}>Load More</button>}
  </section>;
}
