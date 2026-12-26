/**
 * The Seller Tools business rules: matching a Shopify export to the market
 * catalogue, profit, margin, profit per day since release, and the
 * above/below-threshold buckets. Pure, so every rule is unit tested
 * (compare/__tests__/compareMath.test.ts) without rendering the page.
 *
 * Money: Shopify prices and costs are CAD. The market price arrives in USD
 * and is converted with the exchange rate; every derived figure is CAD. Without
 * a rate, everything that compares the two is null.
 */
import { convertUsd } from "../lib/currency";
import { roundToCents } from "../lib/format";
import { daysSinceUtcMs, perDay, releaseDateUtcMs } from "../lib/marketMath";
import { marketProductName, type MarketProduct } from "./marketProducts";
import type { ShopifyRow } from "./shopifyCsv";
import { createTitleMatcher, skuConflict } from "./titleMatch";

/**
 * Where an uploaded row ended up. Every row has exactly one:
 * - compared: matched to a product with a current market price;
 * - check: we have a guess, or the SKU and the title disagree. Not compared
 *   until the seller confirms it;
 * - noMarketPrice: matched, but the product has no current price;
 * - noStorePrice: the file has no readable price for it;
 * - leftOut: the seller took it out;
 * - unmatched: nothing in the catalogue fits.
 */
export type RowStatus = "compared" | "check" | "noMarketPrice" | "noStorePrice" | "leftOut" | "unmatched";

/** How the row's product was found. */
export type MatchedBy = "SKU" | "title" | "you";

/** The seller's own decisions: ShopifyRow.key to a product id, or null for "leave it out". */
export type Picks = Readonly<Record<string, number | null>>;

export type RowMatch = {
  row: ShopifyRow;
  status: RowStatus;
  /** The matched product, or the suggestion while status is "check". */
  product: MarketProduct | null;
  matchedBy: MatchedBy | null;
  /** Why the row is not compared. Empty when it is. */
  reason: string;
  candidates: MarketProduct[];
  /** The suggestion comes with a warning (a case, or a SKU and title that disagree), so it needs its own yes. */
  careful: boolean;
};

export type ComparisonRow = RowMatch & {
  /** The row's number in the file, unique. */
  line: number;
  sku: string;
  title: string;
  /** Name of the matched product, or null. */
  productName: string | null;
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

const skuKey = (sku: string) => sku.trim().toLowerCase();

/** The title without the SKU, which also stands in for a missing title. */
function withoutCode(title: string, code: string): string {
  const literal = code.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return title.replace(new RegExp(`(?<![\\w-])${literal}(?![\\w-])`, "gi"), " ");
}

/**
 * Matches each uploaded row to a product, by SKU first and then by title.
 * Slower than the arithmetic (it reads every title), so it is a separate step
 * that a new exchange rate or threshold does not repeat.
 */
export function createRowMatcher(
  products: readonly MarketProduct[]
): (rows: readonly ShopifyRow[], picks: Picks) => RowMatch[] {
  const byId = new Map(products.map((product) => [product.id, product]));
  const bySku = new Map(
    products.flatMap((product) => (product.sku ? [[skuKey(product.sku), product] as const] : []))
  );
  const matchTitle = createTitleMatcher(products);
  // A pick changes one row; the others need not be read again.
  const automatic = new WeakMap<ShopifyRow, RowMatch>();

  const matchAutomatically = (row: ShopifyRow): RowMatch => {
    const bySkuCode = row.sku ? bySku.get(skuKey(row.sku)) : undefined;
    // The LOT of our own SKU "SM-LOT-BB" is a set, not a lot.
    const title = matchTitle(bySkuCode ? withoutCode(row.title, row.sku) : row.title);
    const others = title.candidates;
    if (bySkuCode) {
      const conflict = skuConflict(bySkuCode, title);
      const candidates = [bySkuCode, ...others.filter((product) => product.id !== bySkuCode.id)];
      return conflict
        ? { row, status: "check", product: bySkuCode, matchedBy: "SKU", reason: conflict, candidates, careful: true }
        : settle(row, bySkuCode, "SKU", candidates);
    }
    if (title.product && title.kind === "sure") return settle(row, title.product, "title", others);
    return {
      row,
      status: title.kind === "doubtful" ? "check" : "unmatched",
      product: title.product,
      matchedBy: title.product ? "title" : null,
      reason: title.reason,
      candidates: others,
      careful: title.careful,
    };
  };

  return (rows, picks) =>
    rows.map((row) => {
      let match = automatic.get(row);
      if (!match) {
        match = matchAutomatically(row);
        automatic.set(row, match);
      }
      const pick = picks[row.key];
      if (pick === null) {
        return { ...match, status: "leftOut", product: null, matchedBy: null, reason: "You left this row out." };
      }
      const picked = pick === undefined ? undefined : byId.get(pick);
      if (picked) return settle(row, picked, "you", match.candidates);
      if (row.shopifyPrice === null) {
        const sure = match.status !== "check";
        return { ...match, ...withoutStorePrice(row), product: sure ? match.product : null };
      }
      return match;
    });
}

function withoutStorePrice(row: ShopifyRow): Pick<RowMatch, "status" | "reason"> {
  return {
    status: "noStorePrice",
    reason: row.unreadablePrice
      ? `We could not read the price "${row.unreadablePrice}". Write it like 1299.99, in Canadian dollars.`
      : "The file has no price for this row.",
  };
}

/** A row whose product is known: compared, unless one of the two prices is missing. */
function settle(
  row: ShopifyRow,
  product: MarketProduct,
  matchedBy: MatchedBy,
  candidates: MarketProduct[]
): RowMatch {
  const match = { row, product, matchedBy, candidates, careful: false };
  if (row.shopifyPrice === null) return { ...match, ...withoutStorePrice(row) };
  return product.usd_price === null
    ? { ...match, status: "noMarketPrice", reason: "We have no current market price for this product." }
    : { ...match, status: "compared", reason: "" };
}

/**
 * Every uploaded row with its figures, in file order; the tables sort it. Only
 * a compared row gets market figures: a guess has none, so no table can show it
 * as a comparison.
 */
export function buildComparisonRows(
  matches: readonly RowMatch[],
  exchangeRate: number | null,
  todayUtcMs: number
): ComparisonRow[] {
  return matches.map((match) => {
    const { row, product, status } = match;
    const { shopifyPrice, shopifyCost } = row;
    const marketPriceUsd = status === "compared" ? (product?.usd_price ?? null) : null;
    // To the cent, as the table prints it: a price equal to the one shown has no difference.
    const exactCad = convertUsd(marketPriceUsd, "CAD", exchangeRate);
    const marketCad = exactCad === null ? null : roundToCents(exactCad);
    const difference = shopifyPrice === null ? null : calculateProfit(roundToCents(shopifyPrice), marketCad);
    const marketProfit = calculateProfit(marketCad, shopifyCost);
    const releaseDate = product?.sets?.release_date ?? null;
    const releaseDateMs = releaseDateUtcMs(releaseDate);
    return {
      ...match,
      line: row.line,
      sku: row.sku,
      title: row.title,
      productName: product ? marketProductName(product) : null,
      shopifyPrice,
      shopifyCost,
      marketPriceUsd,
      marketPriceCad: marketCad,
      difference,
      differencePct:
        difference !== null && marketCad !== null && marketCad > 0 ? (difference / marketCad) * 100 : null,
      shopifyProfit: calculateProfit(shopifyPrice, shopifyCost),
      shopifyMargin: calculateMargin(shopifyPrice, shopifyCost),
      marketProfit,
      marketProfitPerDay: perDay(marketProfit, daysSinceUtcMs(releaseDateMs, todayUtcMs)),
      marketMargin: calculateMargin(marketCad, shopifyCost),
      releaseDate,
      releaseDateMs,
    };
  });
}

/** Lower case without accents: "pokemon" finds "Pokémon". */
const fold = (text: string) =>
  text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

/** Rows whose sku, title or product name hold every word. A blank term keeps all. */
export function filterComparisonRows(
  rows: ComparisonRow[],
  searchTerm: string
): ComparisonRow[] {
  const terms = fold(searchTerm).split(/\s+/).filter(Boolean);
  if (terms.length === 0) return rows;
  return rows.filter((row) => {
    const text = fold(`${row.sku} ${row.title} ${row.productName ?? ""}`);
    return terms.every((term) => text.includes(term));
  });
}

/**
 * Shopify price vs market: more than `thresholdPct` under the market is
 * "Below", more than `thresholdPct` over is "Above", anything within
 * (inclusive) is "OK". Judged by the figures on the screen: the percentage with
 * the one decimal it is printed with, and at a threshold of 0 the cents, because
 * a cent can be 0.0%.
 */
export function getPriceStatus(
  { difference, differencePct }: Pick<ComparisonRow, "difference" | "differencePct">,
  thresholdPct: number
): PriceStatus {
  if (difference === null || differencePct === null) return "N/A";
  const gap = thresholdPct === 0 ? difference : roundPercent(differencePct);
  if (gap < -thresholdPct) return "Below";
  if (gap > thresholdPct) return "Above";
  return "OK";
}

/** A percentage with the one decimal that Seller Tools prints. */
export const roundPercent = (value: number): number => Number(value.toFixed(1));

/** The suggestions that one click may accept together: those without a warning. */
export function plainSuggestions(rows: readonly ComparisonRow[]): ComparisonRow[] {
  return rows.filter((row) => row.status === "check" && row.product !== null && !row.careful);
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
    const status = getPriceStatus(row, thresholdPct);
    if (status === "Below") summary.below += 1;
    else if (status === "Above") summary.above += 1;
    else if (status === "OK") summary.ok += 1;
  }

  return summary;
}
