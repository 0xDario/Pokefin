import type { NamedPack, NavResult } from "./types";

/**
 * The bands of the verdict, in percent of NAV: at or below the first one is a
 * good deal, at or below the second a fair price. Printed under the verdict.
 */
export const PACK_VALUE_BANDS = { belowMaxPercent: -10, nearMaxPercent: 5 } as const;

export const PACK_VALUE_LABELS: Readonly<Record<NavResult["signal"], string>> = {
  buy: "Good Deal",
  hold: "Fair Price",
  avoid: "Overpriced",
};

/** One line printed under the verdict. */
export function packValueBandsText(): string {
  const below = Math.abs(PACK_VALUE_BANDS.belowMaxPercent);
  const near = PACK_VALUE_BANDS.nearMaxPercent;
  return `${PACK_VALUE_LABELS.buy}: ${below}% or more below NAV. ${PACK_VALUE_LABELS.avoid}: more than ${near}% above. ${PACK_VALUE_LABELS.hold}: anything between.`;
}

const toCents = (value: number) => Math.round(value * 100) / 100;

/**
 * Calculate NAV in the user's display currency.
 * Pack prices come from the DB in USD and are converted via `convertPackPrice`,
 * which gives null when the exchange rate it needs is unknown.
 * `promoValue` and `retailPrice` are already in the display currency.
 *
 * Every amount is rounded to cents before it is added up, and the percentage to
 * the one decimal that is shown before it is judged. So the figures on the page
 * add up, and the same percentage never gets two verdicts.
 */
export function calculateNav(
  packs: NamedPack[],
  promoValue: number,
  retailPrice: number,
  getPackPrice: (setId: number) => number | null,
  convertPackPrice: (usd: number) => number | null
): NavResult | null {
  if (packs.length === 0 || retailPrice <= 0) return null;

  // A pack with no current price cannot be valued, and counting it as free
  // would quietly understate the NAV and flip the buy/hold/avoid verdict,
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
      totalValue: toCents(perPackPrice * pack.quantity),
    });
  }

  const totalPackValue = toCents(packBreakdown.reduce((sum, p) => sum + p.totalValue, 0));
  const nav = toCents(totalPackValue + promoValue);
  const premiumDiscount = toCents(retailPrice - nav);
  const premiumDiscountPercent =
    nav > 0 ? Math.round((premiumDiscount / nav) * 1000) / 10 : 0;

  let signal: "buy" | "hold" | "avoid";
  if (premiumDiscountPercent <= PACK_VALUE_BANDS.belowMaxPercent) signal = "buy";
  else if (premiumDiscountPercent <= PACK_VALUE_BANDS.nearMaxPercent) signal = "hold";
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
