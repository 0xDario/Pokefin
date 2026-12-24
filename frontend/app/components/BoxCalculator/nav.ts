import type { NavResult, PackEntry } from "./types";

/**
 * Calculate NAV in the user's display currency.
 * Pack prices come from the DB in USD and are converted via `convertPackPrice`,
 * which gives null when the exchange rate it needs is unknown.
 * `promoValue` and `retailPrice` are already in the display currency (user typed them).
 */
export function calculateNav(
  packs: PackEntry[],
  promoValue: number,
  retailPrice: number,
  getPackPrice: (setId: number) => number | null,
  convertPackPrice: (usd: number) => number | null
): NavResult | null {
  if (packs.length === 0 || retailPrice <= 0) return null;

  // A pack with no current price cannot be valued, and counting it as free
  // would quietly understate the NAV and flip the buy/hold/avoid verdict —
  // the exact "$0.00 reads as a real price" failure the freshness guard
  // exists to prevent. Saved recipes can reference a set whose pack went
  // stale, so this is reachable without touching the picker.
  const packBreakdown: NavResult["packBreakdown"] = [];
  for (const pack of packs) {
    const usdPrice = getPackPrice(pack.setId);
    const perPackPrice = usdPrice === null ? null : convertPackPrice(usdPrice);
    if (perPackPrice === null) return null;
    packBreakdown.push({
      setName: pack.setName,
      quantity: pack.quantity,
      perPackPrice,
      totalValue: perPackPrice * pack.quantity,
    });
  }

  const totalPackValue = packBreakdown.reduce((sum, p) => sum + p.totalValue, 0);
  const nav = totalPackValue + promoValue;
  const premiumDiscount = retailPrice - nav;
  const premiumDiscountPercent = nav > 0 ? (premiumDiscount / nav) * 100 : 0;

  let signal: "buy" | "hold" | "avoid";
  if (premiumDiscountPercent <= -10) signal = "buy";
  else if (premiumDiscountPercent <= 5) signal = "hold";
  else signal = "avoid";

  return {
    totalPackValue,
    promoValue,
    nav,
    retailPrice,
    premiumDiscount,
    premiumDiscountPercent,
    signal,
    packBreakdown,
  };
}
