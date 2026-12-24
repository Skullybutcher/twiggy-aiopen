import type { CartSnapshot } from './chat/LiveCartPanel';

export function previewCartQuantity(
  cart: CartSnapshot, dishId: string | undefined, quantity: number,
  addition?: { restaurant: NonNullable<CartSnapshot['restaurant']>; name: string; unitPrice: number },
  replace = false,
): CartSnapshot {
  const items = replace || dishId === undefined ? [] : [...cart.items];
  const index = items.findIndex((item) => item.dishId === dishId);
  if (index >= 0) {
    if (!quantity) items.splice(index, 1);
    else items[index] = { ...items[index], quantity, subtotal: items[index].unitPrice * quantity };
  } else if (dishId && quantity && addition) {
    items.push({ dishId, name: addition.name, unitPrice: addition.unitPrice, quantity, subtotal: addition.unitPrice * quantity });
  }
  return {
    ...cart, items, total: items.reduce((total, item) => total + item.subtotal, 0),
    restaurant: items.length ? addition?.restaurant ?? cart.restaurant : null,
  };
}
