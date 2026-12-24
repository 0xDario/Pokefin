/**
 * The Seller Tools business rules: matching a Shopify export to the market
 * catalog, profit, margin, profit per day since release, and the
 * above/below-threshold buckets. Pure, so every rule is unit tested
 * (compare/__tests__/compareMath.test.ts) without rendering the page.
 *
 * Money: Shopify prices and costs are CAD. The market price arrives in USD
 * and is converted with the exchange rate; every derived figure is CAD. Without
 * a rate, everything that compares the two is null.
 */
import { convertUsd } from "../lib/currency";
import { daysSinceUtcMs, perDay, releaseDateUtcMs } from "../lib/marketMath";
import type { MarketProduct } from "./marketProducts";
import type { ShopifyProduct } from "./shopifyCsv";

export type ComparisonRow = {
  sku: string;
  title: string;
  shopifyPrice: number | null;
  shopifyCost: number | null;
  marketPriceUsd: number | null;
  marketPriceCad: number | null;
  difference: number | null;
  differencePct: number | null;
  shopifyProfit: number | null;
  shopifyMargin: number | null;
  marketProfit: number | null;
  marketProfitPerDay: number | null;
  marketMargin: number | null;
  releaseDate: string | null;
  releaseDateMs: number | null;
  setName?: string | null;
  productType?: string | null;
  lastUpdated?: string | null;
};

export type PriceStatus = "Below" | "Above" | "OK" | "N/A";

export type ComparisonSummary = {
  total: number;
  below: number;
  above: number;
  ok: number;
  missingCost: number;
};

/** price - cost, or null when either is missing. */
export function calculateProfit(price: number | null, cost: number | null): number | null {
  if (price === null || cost === null) return null;
  return price - cost;
}

/** (price - cost) / price as a percent, or null when missing or price is 0. */
export function calculateMargin(price: number | null, cost: number | null): number | null {
  if (price === null || cost === null || price === 0) return null;
  return ((price - cost) / price) * 100;
}

/**
 * One row per Shopify sku that is in the market catalog with a price.
 * Order follows `shopifyProducts` (the CSV order); the tables sort it.
 */
export function buildComparisonRows(
  shopifyProducts: Record<string, ShopifyProduct>,
  marketProducts: Record<string, MarketProduct>,
  exchangeRate: number | null,
  todayUtcMs: number
): ComparisonRow[] {
  const rows: ComparisonRow[] = [];

  for (const shopifyItem of Object.values(shopifyProducts)) {
    const marketItem = marketProducts[shopifyItem.sku];
    if (!marketItem || marketItem.marketPriceUsd === null) continue;

    const marketCad = convertUsd(marketItem.marketPriceUsd, "CAD", exchangeRate);
    const difference =
      shopifyItem.shopifyPrice !== null && marketCad !== null
        ? shopifyItem.shopifyPrice - marketCad
        : null;
    const differencePct =
      difference !== null && marketCad !== null && marketCad > 0 ? (difference / marketCad) * 100 : null;
    const marketProfit = calculateProfit(marketCad, shopifyItem.shopifyCost);
    const releaseDate = marketItem.releaseDate ?? null;
    const releaseDateMs = releaseDateUtcMs(releaseDate);

    rows.push({
      sku: shopifyItem.sku,
      title: shopifyItem.title,
      shopifyPrice: shopifyItem.shopifyPrice,
      shopifyCost: shopifyItem.shopifyCost,
      marketPriceUsd: marketItem.marketPriceUsd,
      marketPriceCad: marketCad,
      difference,
      differencePct,
      shopifyProfit: calculateProfit(shopifyItem.shopifyPrice, shopifyItem.shopifyCost),
      shopifyMargin: calculateMargin(shopifyItem.shopifyPrice, shopifyItem.shopifyCost),
      marketProfit,
      marketProfitPerDay: perDay(marketProfit, daysSinceUtcMs(releaseDateMs, todayUtcMs)),
      marketMargin: calculateMargin(marketCad, shopifyItem.shopifyCost),
      releaseDate,
      releaseDateMs,
      setName: marketItem.setName,
      productType: marketItem.productType,
      lastUpdated: marketItem.lastUpdated,
    });
  }

  return rows;
}

/** Case-insensitive substring match on sku or title. Blank term keeps all. */
export function filterComparisonRows(
  rows: ComparisonRow[],
  searchTerm: string
): ComparisonRow[] {
  const term = searchTerm.trim().toLowerCase();
  if (!term) return rows;
  return rows.filter(
    (row) =>
      row.sku.toLowerCase().includes(term) || row.title.toLowerCase().includes(term)
  );
}

/**
 * Shopify price vs market: more than `thresholdPct` under the market is
 * "Below", more than `thresholdPct` over is "Above", anything within
 * (inclusive) is "OK".
 */
export function getPriceStatus(
  differencePct: number | null,
  thresholdPct: number
): PriceStatus {
  if (differencePct === null) return "N/A";
  if (differencePct < -thresholdPct) return "Below";
  if (differencePct > thresholdPct) return "Above";
  return "OK";
}

/** The five summary tiles. missingCost counts rows even when status is N/A. */
export function summarizeComparison(
  rows: ComparisonRow[],
  thresholdPct: number
): ComparisonSummary {
  const summary: ComparisonSummary = {
    total: rows.length,
    below: 0,
    above: 0,
    ok: 0,
    missingCost: 0,
  };

  for (const row of rows) {
    if (row.shopifyCost === null) summary.missingCost += 1;
    const status = getPriceStatus(row.differencePct, thresholdPct);
    if (status === "Below") summary.below += 1;
    else if (status === "Above") summary.above += 1;
    else if (status === "OK") summary.ok += 1;
  }

  return summary;
}
