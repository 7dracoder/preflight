// The catalogue is deliberately small: three products, integer cents, no tax.
// The interesting parts of this demo live in how Flagsmith shapes the checkout.

export const PRODUCTS = [
  {
    id: "marigold-blend",
    name: "Marigold Blend",
    price: 1800,
    note: "Honeyed, bright, washed Ethiopia. The one we sell out of.",
    roast: "Filter roast",
    image: "/products/marigold.jpg",
  },
  {
    id: "nightjar-espresso",
    name: "Nightjar Espresso",
    price: 2200,
    note: "Cocoa and cherry syrup. Holds up through oat milk.",
    roast: "Espresso roast",
    image: "/products/nightjar.jpg",
  },
  {
    id: "sunday-filter",
    name: "Sunday Filter",
    price: 1400,
    note: "Low acid, comfort cup. The one your parents ask for.",
    roast: "Filter roast",
    image: "/products/sunday.jpg",
  },
];

export const SHIPPING_FEE_CENTS = 600;

export function productById(id) {
  return PRODUCTS.find((product) => product.id === id);
}

export function money(cents) {
  return (cents / 100).toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
  });
}

/**
 * Cart maths. The free-shipping threshold is not a constant in this file: it is
 * read from Flagsmith on every render, so an operator can change the offer (or
 * target a segment with a better one) without a deploy.
 */
export function totals(cart, freeShippingThresholdCents) {
  const lines = Object.entries(cart)
    .map(([id, qty]) => {
      const product = productById(id);
      return product && qty > 0 ? { product, qty, subtotal: product.price * qty } : null;
    })
    .filter(Boolean);

  const subtotal = lines.reduce((sum, line) => sum + line.subtotal, 0);
  const qualifies = subtotal >= freeShippingThresholdCents || subtotal === 0;
  const shipping = qualifies ? 0 : SHIPPING_FEE_CENTS;

  return {
    lines,
    count: lines.reduce((sum, line) => sum + line.qty, 0),
    subtotal,
    shipping,
    total: subtotal + shipping,
    qualifies,
    remainingForFreeShipping: Math.max(0, freeShippingThresholdCents - subtotal),
  };
}
