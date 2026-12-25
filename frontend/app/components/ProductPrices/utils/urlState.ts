import { isCurrency, type Currency } from "../../../lib/currency";
import type { ChartTimeframe, SortBy, SortDirection, ViewMode } from "../types";

/** The /prices filter and view state that is mirrored in the query string. */
export interface PricesUrlState {
  gen: string;
  type: string;
  q: string;
  sort: SortBy;
  dir: SortDirection;
  view: ViewMode;
  chart: ChartTimeframe;
}

/** Values equal to these are omitted from the URL to keep it clean. */
export const PRICES_URL_DEFAULTS: PricesUrlState = {
  gen: "all",
  type: "all",
  q: "",
  sort: "release_date",
  dir: "desc",
  view: "grouped",
  chart: "3M",
};

/** Query keys owned by /prices, in serialization order. Other keys in the URL are preserved. */
export const PRICES_URL_KEYS = [
  "gen",
  "type",
  "q",
  "sort",
  "dir",
  "view",
  "chart",
] as const satisfies readonly (keyof PricesUrlState)[];

const SORT_KEYS: readonly SortBy[] = ["release_date", "price", "change", "volume"];
const SORT_DIRS: readonly SortDirection[] = ["asc", "desc"];
const VIEW_MODES: readonly ViewMode[] = ["flat", "grouped", "type_grouped"];
const CHART_TIMEFRAMES: readonly ChartTimeframe[] = ["7D", "1M", "3M", "6M", "1Y"];

function pickEnum<T extends string>(value: string | null, allowed: readonly T[], fallback: T): T {
  return value !== null && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

/**
 * Parse a query string ("?a=b", "a=b" or "") into a complete state.
 * Unknown enum values and empty strings fall back to the defaults, so a URL
 * like `?q=` (the home page search form submitted empty) means "no search".
 */
export function parsePricesQuery(search: string): PricesUrlState {
  const params = new URLSearchParams(search);
  const d = PRICES_URL_DEFAULTS;
  return {
    gen: params.get("gen") || d.gen,
    type: params.get("type") || d.type,
    q: params.get("q") || d.q,
    sort: pickEnum(params.get("sort"), SORT_KEYS, d.sort),
    dir: pickEnum(params.get("dir"), SORT_DIRS, d.dir),
    view: pickEnum(params.get("view"), VIEW_MODES, d.view),
    chart: pickEnum(params.get("chart"), CHART_TIMEFRAMES, d.chart),
  };
}

/**
 * Canonical owned-key query for a state: only non-default values, always in
 * PRICES_URL_KEYS order. Two states are equivalent exactly when their
 * serializations are equal.
 */
export function serializePricesState(state: PricesUrlState): string {
  const params = new URLSearchParams();
  for (const key of PRICES_URL_KEYS) {
    if (state[key] !== PRICES_URL_DEFAULTS[key]) {
      params.set(key, state[key]);
    }
  }
  return params.toString();
}

/** True when a query string carries any of the page's own keys. */
export function hasPricesQuery(search: string): boolean {
  const params = new URLSearchParams(search);
  return PRICES_URL_KEYS.some((key) => params.has(key));
}

/**
 * The query key /prices used for the display currency before it became one
 * preference for the whole site (context/CurrencyContext.tsx).
 */
export const LEGACY_CURRENCY_KEY = "currency";

/** "USD" or "CAD" from an old link's ?currency= value, else null. */
export function legacyCurrencyParam(search: string): Currency | null {
  const value = new URLSearchParams(search).get(LEGACY_CURRENCY_KEY);
  return isCurrency(value) ? value : null;
}
