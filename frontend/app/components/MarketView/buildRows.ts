import { getVolumeTrendPercent } from "../../lib/marketPulse";
import { derivedFromPrice, hasCurrentPrice, historyUpToPrice } from "../../lib/priceGuard";
import type {
  PriceHistoryEntry,
  Product,
  VolumeMetricsSummary,
} from "../ProductPrices/types";
import {
  daysSinceUtcMs,
  getReturnPercent,
  perDay,
  releaseDateUtcMs,
} from "../../lib/marketMath";

export const RETURN_WINDOWS = [
  { label: "7D", days: 7 },
  { label: "1M", days: 30 },
  { label: "3M", days: 90 },
  { label: "6M", days: 180 },
  { label: "1Y", days: 365 },
] as const;

// Re-exported under the names MarketView.tsx and buildRows.test.ts import.
export { DAY_MS, releaseDateUtcMs as getReleaseMs } from "../../lib/marketMath";

export type ReturnWindowLabel = (typeof RETURN_WINDOWS)[number]["label"];

export type ReturnMap = Record<ReturnWindowLabel, number | null>;

export interface MarketRow {
  product: Product;
  history: PriceHistoryEntry[] | undefined;
  returns: ReturnMap;
  releaseMs: number | null;
  daysSinceRelease: number | null;
  price: number | null;
  pricePerDay: number | null;
  cagr: number | null;
  maxDrawdown: number | null;
  volatility30d: number | null;
  unitsSold30d: number | null;
  volumeTrend: number | null;
}

/**
 * One table row's derived stats, and its history up to the price it shows.
 * Pure: `todayUtcMs` is passed in.
 */
export function buildMarketRow(
  product: Product,
  loadedHistory: PriceHistoryEntry[] | undefined,
  volume: VolumeMetricsSummary | undefined,
  convertPrice: (usdPrice: number) => number | null,
  todayUtcMs: number
): MarketRow {
  // `??` cannot tell "withheld" from "not supplied", so recomputing from
  // raw history here would resurrect every return the guard nulled — and
  // now that the producers null the whole returns object when the price
  // is withheld, all five windows would fall through at once. A product
  // with no current price has nothing to measure a return from, so the
  // recompute is skipped entirely rather than per-window.
  //
  // The same goes for one null window in a returns object the server did
  // send: it withheld that return (0028: no price near the start of the
  // window), and measuring it here once the chart loads the history would
  // turn "--" into a figure covering a different period.
  const priced = hasCurrentPrice(product);
  const history = loadedHistory && historyUpToPrice(loadedHistory, product);
  const measured = product.returns;
  const returns: ReturnMap = !priced
    ? { "7D": null, "1M": null, "3M": null, "6M": null, "1Y": null }
    : measured
      ? {
          "7D": measured["7D"] ?? null,
          "1M": measured["1M"] ?? null,
          "3M": measured["3M"] ?? null,
          "6M": measured["6M"] ?? null,
          "1Y": measured["1Y"] ?? null,
        }
      : {
          "7D": getReturnPercent(history, 7),
          "1M": getReturnPercent(history, 30),
          "3M": getReturnPercent(history, 90),
          "6M": getReturnPercent(history, 180),
          "1Y": getReturnPercent(history, 365),
        };
  const releaseMs = releaseDateUtcMs(product.sets?.release_date);
  const daysSinceRelease = daysSinceUtcMs(releaseMs, todayUtcMs);
  const price = derivedFromPrice(product, () =>
    convertPrice(product.usd_price as number)
  );
  const pricePerDay = perDay(price, daysSinceRelease);
  // CAGR is a return like any other: its end point is the newest history
  // row, which for a stale product is the price this row renders as "--".
  // Max drawdown and volatility stay ungated: they describe the recorded
  // series rather than measuring from it to today.
  // Only the server's figures. Computing them here once a chart has loaded the
  // history gave one row a value in a column of blanks, and moved it to the
  // top of the table while the visitor was opening it.
  const metrics = product.historyMetrics;
  const cagr = derivedFromPrice(product, () => metrics?.cagr ?? null);
  const maxDrawdown = metrics?.maxDrawdown ?? null;
  const volatility30d = metrics?.volatility30d ?? null;
  const unitsSold30d = volume?.units_sold_30d ?? null;
  const volumeTrend = getVolumeTrendPercent(
    unitsSold30d,
    volume?.units_sold_prior_30d ?? null
  );

  return {
    product,
    history,
    returns,
    releaseMs,
    daysSinceRelease,
    price,
    pricePerDay,
    cagr,
    maxDrawdown,
    volatility30d,
    unitsSold30d,
    volumeTrend,
  };
}

export function buildMarketRows(
  products: readonly Product[],
  priceHistory: Readonly<Record<number, PriceHistoryEntry[]>>,
  volumeMetrics: Readonly<Record<number, VolumeMetricsSummary>>,
  convertPrice: (usdPrice: number) => number | null,
  todayUtcMs: number
): MarketRow[] {
  return products.map((product) =>
    buildMarketRow(
      product,
      priceHistory[product.id],
      volumeMetrics[product.id],
      convertPrice,
      todayUtcMs
    )
  );
}

interface CachedMarketRow {
  inputs: [Product, PriceHistoryEntry[] | undefined, VolumeMetricsSummary | undefined, unknown, number];
  row: MarketRow;
}

/**
 * A `buildMarketRows` with the same signature and results that hands back the
 * SAME row object for a product whose inputs are all unchanged. That identity
 * lets `memo(MarketTableRow)` skip every row except the one whose history just
 * loaded (F125): useProductData replaces only the loaded product's entry in
 * `priceHistory`.
 *
 * One builder per MarketView instance, made in a lazy useState. The cache is
 * keyed by product id and so bounded by the catalog size.
 */
export function createMarketRowsBuilder(): typeof buildMarketRows {
  const cache = new Map<number, CachedMarketRow>();

  return (products, priceHistory, volumeMetrics, convertPrice, todayUtcMs) =>
    products.map((product) => {
      const inputs: CachedMarketRow["inputs"] = [
        product,
        priceHistory[product.id],
        volumeMetrics[product.id],
        convertPrice,
        todayUtcMs,
      ];
      const cached = cache.get(product.id);
      if (cached && cached.inputs.every((input, index) => input === inputs[index])) {
        return cached.row;
      }
      const row = buildMarketRow(inputs[0], inputs[1], inputs[2], convertPrice, todayUtcMs);
      cache.set(product.id, { inputs, row });
      return row;
    });
}
