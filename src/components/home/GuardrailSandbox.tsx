'use client';

import { useState } from 'react';
import { checkDishGuardrails } from '@/domain/guardrails';
import type { Diet, DishGuardrailsInput } from '@/domain/guardrails';
import styles from './home.module.css';

const diets: [Diet, string][] = [['veg', 'Veg'], ['jain', 'Jain'], ['eggetarian', 'Eggetarian'], ['nonveg', 'Non-veg']];
const exclusions = [['peanut', 'Peanut'], ['dairy', 'Dairy'], ['egg', 'Egg'], ['tree_nut', 'Tree nut']];
const dishes: (DishGuardrailsInput['dish'] & { name: string })[] = [
  { id: 'paneer', restaurantId: 'sample', name: 'Paneer Tikka Bowl', price: 240, vegType: 'veg', jainFriendly: false, allergens: ['dairy'] },
  { id: 'dosa', restaurantId: 'sample', name: 'Peanut Chutney Dosa', price: 160, vegType: 'veg', jainFriendly: false, allergens: ['peanut'] },
  { id: 'roll', restaurantId: 'sample', name: 'Double Egg Roll', price: 180, vegType: 'egg', jainFriendly: false, allergens: ['egg', 'gluten'] },
  { id: 'khichdi', restaurantId: 'sample', name: 'Jain Dal Khichdi', price: 210, vegType: 'veg', jainFriendly: true, allergens: [] },
];

export default function GuardrailSandbox() {
  const [diet, setDiet] = useState<Diet>('veg');
  const [allergens, setAllergens] = useState(['peanut']);
  const [cap, setCap] = useState(300);
  const results = dishes.map((dish) => ({
    dish,
    result: checkDishGuardrails({
      user: { diet, allergens, defaultBudget: cap },
      constraints: {},
      cart: { restaurantId: null, currentTotal: 0 },
      dish,
      quantity: 1,
      restaurantOpen: true,
    }),
  }));
  const permitted = results.filter(({ result }) => result.allowed).length;

  return (
    <section className={`${styles.card} ${styles.sandbox}`} aria-labelledby="sandbox-title">
      <h2 id="sandbox-title" className={styles.srOnly}>Live guardrail sandbox</h2>
      <div className={styles.sandboxControls}>
        <div className={styles.sandboxTop}>
          <div className={styles.diets} role="group" aria-label="Diet">
            {diets.map(([value, label]) => (
              <button type="button" key={value} aria-pressed={diet === value} onClick={() => setDiet(value)}>{label}</button>
            ))}
          </div>
          <label className={styles.budget}>
            Cap
            <input type="range" min={100} max={400} step={10} value={cap}
              aria-label="Sample budget cap" aria-valuetext={`₹${cap}`} onChange={(event) => setCap(event.currentTarget.valueAsNumber)} />
            <output className="tabular-nums">₹{cap}</output>
          </label>
        </div>
        <div className={styles.exclusions} role="group" aria-label="Exclude allergens">
          <span>Exclude</span>
          {exclusions.map(([value, label]) => (
            <button type="button" key={value} className={styles.chip} aria-pressed={allergens.includes(value)}
              onClick={() => setAllergens((current) => current.includes(value)
                ? current.filter((entry) => entry !== value) : [...current, value])}>{label}</button>
          ))}
        </div>
      </div>
      <ul className={styles.dishes} aria-label="Sample dishes">
        {results.map(({ dish, result }) => (
          <li key={dish.id}>
            <span className={result.allowed ? undefined : styles.refusedDish}>{dish.name}</span>
            <span className="tabular-nums">₹{dish.price}</span>
            <code className={result.allowed ? styles.allowed : styles.blocked} title={result.allowed ? undefined : result.message}>
              {result.allowed ? 'ALLOWED' : result.reasonCode}
            </code>
          </li>
        ))}
      </ul>
      <p className={`${styles.sandboxSummary} tabular-nums`} role="status">
        {permitted} permitted · {results.length - permitted} blocked · ₹{cap} cap per dish
      </p>
    </section>
  );
}
