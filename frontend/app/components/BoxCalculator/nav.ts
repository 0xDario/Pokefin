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

const CENTS = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2, useGrouping: false });
/**
 * Rounded exactly as formatMoney prints it. Math.round(value * 100) makes 4.01
 * of 4.015, which is printed as 4.02. The sum turns -0 into 0.
 */
const toCents = (value: number) => Number(CENTS.format(value)) + 0;

/**
 * The price of one pack in the display currency, rounded to cents, and what
 * `quantity` of them cost at that price. null when `convert` has no rate.
 */
export function packAmounts(
  usdPrice: number,
  quantity: number,
  convert: (usd: number) => number | null
): { perPack: number; total: number } | null {
  const converted = convert(usdPrice);
  if (converted === null) return null;
  const perPack = toCents(converted);
  return { perPack, total: toCents(perPack * quantity) };
}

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
    const amounts =
      usdPrice === null ? null : packAmounts(usdPrice, pack.quantity, convertPackPrice);
    if (amounts === null) return null;
    packBreakdown.push({
      setName: pack.setName,
      quantity: pack.quantity,
      perPackPrice: amounts.perPack,
      totalValue: amounts.total,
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
