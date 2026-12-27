'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { rupees } from '@/components/chat/LiveCartPanel';
import type { searchRestaurants } from '@/services/search';
import { profileReadout, useRestaurantProfile } from './restaurantPresentation';
import styles from './restaurants.module.css';

type Results = Awaited<ReturnType<typeof searchRestaurants>> & { availableCuisines: string[] };
const emptyFilters = { q: '', cuisine: '', veg: false, maxPrice: '', minRating: '', maxEta: '', minSpice: '' };
const numberFilters = [
  { key: 'maxPrice', label: 'Max price (₹)', min: 1 },
  { key: 'minRating', label: 'Min rating', min: 0, max: 5, step: 0.1 },
  { key: 'maxEta', label: 'Max ETA (minutes)', min: 1 },
  { key: 'minSpice', label: 'Min spice', min: 1, max: 5 },
] as const;
const quickFilters = [{ key: 'maxPrice', value: '300', label: 'Under ₹300' }, { key: 'maxEta', value: '30', label: '≤ 30 min' }, { key: 'minSpice', value: '4', label: 'Spicy 4+' }] as const;

export default function RestaurantBrowseClient() {
  const [filters, setFilters] = useState(emptyFilters);
  const [cuisines, setCuisines] = useState<string[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [results, setResults] = useState<Results | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [sort, setSort] = useState('recommended');
  const [openOnly, setOpenOnly] = useState(false);
  const [jainOnly, setJainOnly] = useState(false);
  const profile = useRestaurantProfile();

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
        setCuisines(page.availableCuisines);
        if (filters.cuisine && !page.availableCuisines.includes(filters.cuisine)) {
          update('cuisine', '');
          return;
        }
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
  const restaurants = results?.restaurants ?? [];
  const visible = restaurants.flatMap((restaurant) => {
    if (openOnly && !restaurant.open) return [];
    if (!jainOnly) return [restaurant];
    const matchingDishes = restaurant.matchingDishes.filter((dish) => dish.jainFriendly === true && dish.vegType === 'veg');
    if (!matchingDishes.length) return [];
    const estimates = matchingDishes.flatMap((dish) => dish.etaMinutes === null ? [] : [dish.etaMinutes]);
    return [{ ...restaurant, matchingDishes, etaMinutes: estimates.length ? Math.min(...estimates) : null }];
  });
  if (sort === 'eta') visible.sort((a, b) => (a.etaMinutes ?? Infinity) - (b.etaMinutes ?? Infinity));
  if (sort === 'rating') visible.sort((a, b) => b.rating - a.rating);

  return (
    <section className={styles.page} aria-labelledby="restaurants-title">
      <header className={styles.browseHeader}>
        <div className={styles.titleGroup}>
          <h1 id="restaurants-title">Restaurants{profile?.city ? ` in ${profile.city}` : ''}</h1>
          {results && <span className={`${styles.meta} tabular-nums`}>
            {visible.filter(({ open }) => open).length} open · {visible.length} {results.nextCursor ? 'shown' : 'total'}
          </span>}
        </div>
        <Link className={styles.quietLink} href="/chat">Ask Genie instead <span aria-hidden="true">→</span></Link>
      </header>
      <section className={`${styles.card} ${styles.filters}`} aria-label="Filter restaurants">
        <div className={styles.filterFields}>
          <label className={styles.search}>
            <span className={styles.srOnly}>Search restaurants</span>
            <input type="search" maxLength={120} placeholder="Search restaurants, cuisines, or dishes…"
              value={filters.q} onChange={(event) => update('q', event.target.value)} />
          </label>
          <select aria-label="Cuisine" value={filters.cuisine} onChange={(event) => update('cuisine', event.target.value)}>
            <option value="">All cuisines</option>
            {cuisines.map((cuisine) => <option key={cuisine}>{cuisine}</option>)}
          </select>
          <select aria-label="Sort loaded restaurants" value={sort} onChange={(event) => setSort(event.target.value)}>
            <option value="recommended">Recommended</option>
            <option value="eta">Fastest ETA</option>
            <option value="rating">Highest rating</option>
          </select>
        </div>
        <div className={styles.filterFooter}>
          <div className={styles.chips} role="group" aria-label="Quick filters">
            <button type="button" className={styles.chip} aria-pressed={openOnly} onClick={() => setOpenOnly(!openOnly)}>Open now</button>
            {quickFilters.map(({ key, value, label }) => (
              <button type="button" key={key} className={`${styles.chip} tabular-nums`} aria-pressed={filters[key] === value}
                onClick={() => update(key, filters[key] === value ? '' : value)}>{label}</button>
            ))}
            <button type="button" className={styles.chip} aria-pressed={jainOnly} onClick={() => setJainOnly(!jainOnly)}>Jain friendly</button>
            <button type="button" className={styles.chip} aria-pressed={filters.veg} onClick={() => update('veg', !filters.veg)}>Veg only</button>
          </div>
          <div className={styles.profile}>
            {profile && <span className="tabular-nums">Profile active · {profileReadout(profile)}</span>}
            <Link className={styles.quietLink} href="/profile" aria-label="Edit safety profile">Edit</Link>
          </div>
        </div>
        <details className={styles.advanced}>
          <summary>More filters</summary>
          <div className={styles.advancedFields}>
            {numberFilters.map(({ key, label, min, ...bounds }) => <label key={key}>
              {label}<input type="number" min={min} {...bounds} value={filters[key]}
                onChange={(event) => update(key, event.target.value)} />
            </label>)}
          </div>
          <button type="button" className={styles.secondary} onClick={() => {
            setFilters({ ...emptyFilters }); setCursor(null); setResults(null); setError(''); setLoading(true);
            setSort('recommended'); setOpenOnly(false); setJainOnly(false);
          }}>Reset filters</button>
        </details>
      </section>
      {error && <div className={styles.error} role="alert">
        <span>{error}</span>
        <button type="button" className={styles.secondary}
          onClick={() => { setError(''); setLoading(true); setAttempt((value) => value + 1); }}>Try again</button>
      </div>}
      {excluded > 0 && <p className={`${styles.meta} ${styles.exclusionNotice}`}>{excluded} dishes excluded by diet, allergen, vegetarian filters, or missing safety information.</p>}
      <div className={styles.directory} aria-busy={loading}>
        {visible.map((restaurant) => {
          const href = `/restaurants/${restaurant.id}`;
          const hidden = restaurant.excludedCounts.diet + restaurant.excludedCounts.allergen + restaurant.excludedCounts.unverified;
          return (
            <article key={restaurant.id} className={`${styles.card} ${styles.restaurantCard}`} data-closed={!restaurant.open}>
              <header className={styles.cardHeading}>
                <div>
                  <h2><Link className={styles.nameLink} href={href}>{restaurant.name}</Link></h2>
                  <p className={styles.meta}>
                    <span>{restaurant.cuisine} · {restaurant.city}</span>
                    <span className={`${styles.availability} tabular-nums`} data-open={restaurant.open}>{restaurant.open ? 'Open' : 'Closed'}</span>
                    <span className="tabular-nums" title="Usual hours">{restaurant.openHours || 'Hours unavailable'}</span>
                  </p>
                </div>
                <span className={`${styles.cardMetrics} tabular-nums`}>{restaurant.rating.toFixed(1)} ★ · {restaurant.etaMinutes === null ? 'ETA unavailable' : `${restaurant.etaMinutes} min`}</span>
              </header>
              <div className={styles.matches}>
                <h3 className={`${styles.meta} tabular-nums`}>Safe matches</h3>
                <ul>
                  {restaurant.matchingDishes.slice(0, 3).map((dish) => <li key={dish.id}>
                    <span>{dish.name}</span><span className="tabular-nums">{rupees(dish.price)}</span>
                  </li>)}
                </ul>
              </div>
              <footer className={styles.cardFooter}>
                <span className={`${styles.meta} tabular-nums`}>
                  {hidden ? `${hidden} ${hidden === 1 ? 'dish' : 'dishes'} hidden by safety filters` : `Price band ${restaurant.priceBand}`}
                </span>
                <Link className={styles.quietLink} href={href} aria-label={`View menu at ${restaurant.name}`}>View menu <span aria-hidden="true">→</span></Link>
              </footer>
            </article>
          );
        })}
      </div>
      {loading && <p className={styles.feedback} role="status">Loading restaurants…</p>}
      {!loading && !error && results && !visible.length && <p className={styles.feedback}>
        {results.nextCursor ? 'No matches in the loaded results. Load more to continue.' : 'No restaurants match these filters.'}
      </p>}
      {results?.nextCursor && !error && <div className={styles.pagination}>
        <button className={styles.secondary} type="button" disabled={loading}
          onClick={() => { setLoading(true); setCursor(results.nextCursor); }}>Load more restaurants</button>
        <span className={`${styles.meta} tabular-nums`}>{restaurants.length} loaded</span>
      </div>}
    </section>
  );
}
