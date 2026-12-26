/**
 * What a holding cost, in the currency on screen. The one place that converts
 * purchase prices; the portfolio, the chart and the import all use it.
 *
 * A holding keeps the price in the currency it was paid in. Shown in that
 * currency, it is the exact amount that was entered. Shown in the other one, it
 * is converted at the exchange rate of the purchase date, so a past cost never
 * changes. Current values use the latest rate, like every price on the site.
 *
 * The price of one unit that was converted is rounded to cents, the amount on
 * the page, before it is multiplied: ten at C$86.05 cost C$860.50. So something
 * bought at today's price shows no gain, whatever its quantity.
 *
 * The database converts by the same rule when it stores a CAD price
 * (apply_purchase_currency, migration 0051), but with the rates it has at that
 * moment. The page converts again, so that a rate published later is used.
 */
import type { Currency, ExchangeRateSnapshot } from "./currency";
import { formatDateOnly, formatMoney, roundToCents } from "./format";
import { utcDateKey } from "./validation";

/** The last rate of each day we have one for: [YYYY-MM-DD, CAD for one USD], oldest first. */
export type DailyRates = ReadonlyArray<readonly [date: string, rate: number]>;

export const NO_DAILY_RATES: DailyRates = [];

/** A price in the currency it was paid in: what the holding routes accept. */
export type PurchasePriceInput =
  | { purchase_currency?: "USD"; purchase_price_usd: number }
  | { purchase_currency: "CAD"; purchase_price_native: number };

/** The price columns of a stored holding. Both new ones are absent before migration 0051. */
export type StoredPurchasePrice = {
  purchase_price_usd: number;
  purchase_currency?: Currency;
  purchase_price_native?: number | null;
  purchase_date: string;
};

/** The exchange rates the page knows. */
export type KnownRates = {
  /** The rate current prices are shown with, or null when none could be read. */
  latestRate: ExchangeRateSnapshot | null;
  dailyRates: DailyRates;
};
type RatesForCad = KnownRates & { latestRate: ExchangeRateSnapshot };

/** The currency on screen, with every rate needed to show amounts in it. Without a rate it is USD. */
export type MoneyView = ({ currency: "USD" } & KnownRates) | ({ currency: "CAD" } & RatesForCad);

export const USD_VIEW: MoneyView = { currency: "USD", latestRate: null, dailyRates: NO_DAILY_RATES };

/** A MoneyView from what useCurrency() knows and the daily rates of GET /api/portfolio. */
export function toMoneyView(
  { currency, exchangeRate, exchangeRateDate }: {
    currency: Currency;
    exchangeRate: number | null;
    exchangeRateDate: string | null;
  },
  dailyRates: DailyRates
): MoneyView {
  const latestRate =
    exchangeRate !== null && exchangeRateDate !== null
      ? { rate: exchangeRate, date: exchangeRateDate }
      : null;
  return currency === "CAD" && latestRate
    ? { currency, latestRate, dailyRates }
    : { currency: "USD", latestRate, dailyRates };
}

export type DayRate = ExchangeRateSnapshot & {
  /**
   * - "day": the rate of that day, or of the last business day before it.
   * - "earliest": the day is before our first rate, so this is that first one.
   * - "latest": the past rates could not be loaded, so this is today's.
   */
  basis: "day" | "earliest" | "latest";
};

/** The exchange rate to use for something that happened on `day`, or null when none is known. */
export function rateForDay(day: string, rates: RatesForCad): DayRate;
export function rateForDay(day: string, rates: KnownRates): DayRate | null;
export function rateForDay(day: string, { latestRate, dailyRates }: KnownRates): DayRate | null {
  // Today uses the page's rate, like every current price on it. So does a past
  // day after that rate, unless we know a newer one: a tab keeps its rate for hours.
  const newestDay = dailyRates.at(-1)?.[0] ?? "";
  if (latestRate && day >= latestRate.date && (day >= utcDateKey() || newestDay <= latestRate.date)) {
    return { ...latestRate, basis: "day" };
  }
  if (dailyRates.length === 0) return latestRate && { ...latestRate, basis: "latest" };
  if (day < dailyRates[0][0]) {
    return { date: dailyRates[0][0], rate: dailyRates[0][1], basis: "earliest" };
  }
  let low = 0;
  let high = dailyRates.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (dailyRates[middle][0] <= day) low = middle;
    else high = middle - 1;
  }
  return { date: dailyRates[low][0], rate: dailyRates[low][1], basis: "day" };
}

/** The price of one unit as it was entered. */
export function paidPrice(holding: StoredPurchasePrice): { amount: number; currency: Currency } {
  return holding.purchase_currency === "CAD" && typeof holding.purchase_price_native === "number"
    ? { amount: holding.purchase_price_native, currency: "CAD" }
    : { amount: holding.purchase_price_usd, currency: "USD" };
}

/** What the routes expect for a price a person typed. */
export function toPurchasePriceInput(amount: number, currency: Currency): PurchasePriceInput {
  return currency === "CAD"
    ? { purchase_currency: "CAD", purchase_price_native: amount }
    : { purchase_currency: "USD", purchase_price_usd: amount };
}

export type ShownPrice = {
  /** In the currency on screen: as it was entered, or converted and rounded to cents. */
  amount: number;
  /** The rate it was converted with. Null when it is the amount that was entered, or the rate is unknown. */
  convertedAt: DayRate | null;
};

/** The price of one unit in the currency on screen. */
export function purchasePriceIn(holding: StoredPurchasePrice, view: MoneyView): ShownPrice {
  const paid = paidPrice(holding);
  if (paid.currency === view.currency) return { amount: paid.amount, convertedAt: null };
  if (view.currency === "CAD") {
    const rate = rateForDay(holding.purchase_date, view);
    return { amount: roundToCents(paid.amount * rate.rate), convertedAt: rate };
  }
  const rate = rateForDay(holding.purchase_date, view);
  // The database converted the price when it was saved, which can be hours before
  // the rate of that day was published. That amount stands in while the rate is unknown.
  if (rate === null || rate.basis === "latest") {
    return { amount: roundToCents(holding.purchase_price_usd), convertedAt: null };
  }
  return { amount: roundToCents(paid.amount / rate.rate), convertedAt: rate };
}

/** A US dollar value of a past day in the currency on screen, at the rate of that day. */
export function valueOnDay(usd: number | null, day: string, view: MoneyView): number | null {
  if (usd === null || view.currency === "USD") return usd;
  return usd * rateForDay(day, view).rate;
}

/** The current US dollar price of one unit in the currency on screen, at the latest rate, in whole cents. */
export function currentPriceIn(usd: number | null, view: MoneyView): number | null {
  if (usd === null) return null;
  return roundToCents(view.currency === "USD" ? usd : usd * view.latestRate.rate);
}

/** "Jan 15, 2026 rate", or what stands in for it. */
export function describeRate(rate: DayRate): string {
  if (rate.basis === "latest") return "today's rate";
  const text = `the ${formatDateOnly(rate.date)} rate`;
  return rate.basis === "earliest" ? `${text}, the earliest we have` : text;
}

/** "About US$93.60 at the Jan 15, 2026 rate", for a price typed in another currency. Null without a rate. */
export function conversionHint(
  amount: number,
  from: Currency,
  day: string,
  rates: KnownRates
): string | null {
  const rate = rateForDay(day, rates);
  if (!rate) return null;
  const [to, converted]: [Currency, number] =
    from === "CAD" ? ["USD", amount / rate.rate] : ["CAD", amount * rate.rate];
  return `About ${formatMoney(converted, to)} at ${describeRate(rate)}.`;
}
