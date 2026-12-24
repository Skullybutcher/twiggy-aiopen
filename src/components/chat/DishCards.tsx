import type { DishCard } from '@/lib/dish-card';
import { rupees } from './LiveCartPanel';
import type { CartSnapshot } from './LiveCartPanel';
import styles from './chat.module.css';

const dietLabel = { veg: 'Veg', egg: 'Egg', nonveg: 'Non-veg' };

export default function DishCards({ cards, cart, disabled, error, onQuantity }: {
  cards: DishCard[];
  cart: CartSnapshot | null;
  disabled: boolean;
  error: { dishId: string; message: string } | null;
  onQuantity: (dish: DishCard, quantity: number) => void;
}) {
  const multipleRestaurants = new Set(cards.map(({ restaurantId }) => restaurantId)).size > 1;
  return (
    <section className={styles.dishChoices} aria-label="Dish choices">
      {multipleRestaurants && <p className={styles.muted}>Your cart can hold dishes from one restaurant at a time.</p>}
      <ul className={styles.dishGrid}>
        {cards.map((dish) => {
          const count = cart?.items.find(({ dishId }) => dishId === dish.dishId)?.quantity ?? 0;
          const locked = disabled || !cart;
          return (
            <li key={dish.dishId} className={styles.dishCard}>
              <div className={styles.dishTitle}>
                <span className={styles.dietDot} data-diet={dish.vegType ?? undefined}
                  aria-label={dish.vegType ? dietLabel[dish.vegType] : 'Diet label unavailable'} role="img"
                  title={dish.vegType ? dietLabel[dish.vegType] : 'Diet label unavailable'} />
                <strong>{dish.name}</strong>
                <span className="tabular-nums">{rupees(dish.price)}</span>
              </div>
              <div className={styles.dishDetails}>
                <span>{dish.restaurantName}</span><span className={styles.dishOpen}>Open</span>
                <span className={styles.dishFits}>✓ Fits your rules</span>
              </div>
              {dish.memoryReason && <p className={styles.dishMemory}>{dish.memoryReason}</p>}
              <div className={styles.dishControls}>
                {count > 0 ? <>
                  <button type="button" aria-label={`Decrease ${dish.name} quantity`} disabled={locked} onClick={() => onQuantity(dish, count - 1)}>−</button>
                  <span className="tabular-nums" aria-live="polite">{count}</span>
                  <button type="button" aria-label={`Increase ${dish.name} quantity`} disabled={locked || count >= 20} onClick={() => onQuantity(dish, count + 1)}>+</button>
                </> : <button type="button" aria-label={`Add ${dish.name}`} disabled={locked} onClick={() => onQuantity(dish, 1)}>+ Add</button>}
              </div>
              {error?.dishId === dish.dishId && <p className={styles.dishError} role="alert">{error.message}</p>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
