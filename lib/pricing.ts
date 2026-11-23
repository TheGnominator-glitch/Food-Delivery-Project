// FR14, FR16, FR18, FR33: what one line costs: the item's price plus its extras' prices, times the quantity.
// Used for the cart, checkout and past orders, so all three always agree.
export function priceLine(basePrice: number, extras: { price: number }[], quantity: number) {
  const unitPrice = basePrice + extras.reduce((sum, e) => sum + e.price, 0);
  return { unitPrice, lineTotal: unitPrice * quantity };
}
