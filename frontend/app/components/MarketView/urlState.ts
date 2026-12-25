import type { SortDirection } from "../../lib/sorting";
import { SORTABLE_COLUMNS, columnById } from "./columns";

export const AGE_FILTER_OPTIONS = [
  { label: "All Ages", value: "all", minDays: 0 },
  { label: "1 Month+", value: "1m", minDays: 30 },
  { label: "3 Months+", value: "3m", minDays: 90 },
  { label: "6 Months+", value: "6m", minDays: 180 },
  { label: "1 Year+", value: "1y", minDays: 365 },
] as const;

/** What the visitor chose on /market. Kept in the query string, so Back, a reload and a shared link show the same list. */
export interface MarketUrlState {
  gen: string;
  age: string;
  q: string;
  /** A column id. */
  sort: string;
  dir: SortDirection;
  cols: "key" | "all";
}

/** Query keys owned by /market, in serialization order. Other keys in the URL are preserved. */
export const MARKET_URL_KEYS = [
  "gen",
  "age",
  "q",
  "sort",
  "dir",
  "cols",
] as const satisfies readonly (keyof MarketUrlState)[];

export const MARKET_NO_FILTERS = { gen: "all", age: "all", q: "" };
const DEFAULT_SORT = "release_date";

/** Values equal to these stay out of the URL. The direction depends on the column. */
function defaultsFor(sort: string): MarketUrlState {
  return { ...MARKET_NO_FILTERS, sort: DEFAULT_SORT, dir: columnById(sort).sort!.first, cols: "key" };
}

/** Parse a query string into a complete state. Unknown values mean the default. */
export function parseMarketQuery(search: string): MarketUrlState {
  const params = new URLSearchParams(search);
  const oneOf = (key: string, allowed: readonly string[]) => {
    const value = params.get(key);
    return value !== null && allowed.includes(value) ? value : null;
  };
  const sort = oneOf("sort", SORTABLE_COLUMNS.map(({ id }) => id)) ?? DEFAULT_SORT;
  const defaults = defaultsFor(sort);
  return {
    gen: params.get("gen") || defaults.gen,
    age: oneOf("age", AGE_FILTER_OPTIONS.map(({ value }) => value)) ?? defaults.age,
    q: params.get("q") || defaults.q,
    sort,
    dir: (oneOf("dir", ["asc", "desc"]) as SortDirection | null) ?? defaults.dir,
    cols: params.get("cols") === "all" ? "all" : defaults.cols,
  };
}

/** The owned part of the query for a state: only what differs from the defaults. */
export function serializeMarketState(state: MarketUrlState): string {
  const defaults = defaultsFor(state.sort);
  const params = new URLSearchParams();
  for (const key of MARKET_URL_KEYS) {
    if (state[key] !== defaults[key]) params.set(key, state[key]);
  }
  return params.toString();
}
