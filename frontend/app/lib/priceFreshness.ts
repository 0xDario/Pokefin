import { resolvePrice, type PriceEvidence } from "./priceGuard";
import type {
  HoldingWithProduct,
  ProductSearchResult,
} from "../components/Portfolio/types";

/**
 * The price-freshness decision for holdings and product search results, with
 * no I/O, so the browser (lib/portfolio.ts) and the portfolio route handlers
 * (lib/server/portfolioRepo.ts) apply exactly the same rule. Each side fetches
 * its own inputs: the guarded market summaries, and for products those
 * summaries do not describe, the newest in-window price-history row.
 */

export type ProductWithPrice = {
  id: number;
  usd_price: number | null;
  price_recorded_at?: string | null;
};

/** Same shape as clientMarketData's NewestPricedAt and serverMarketData's map values. */
export type NewestPricedAt = { recordedAt: string; usdPrice: number | null };

/**
 * Products that need a scoped freshness lookup: those the summaries map does
 * not describe (deactivated products). Empty when the map itself failed to
 * load, because then no verdict is reached for anyone and pickGuardedPrice
 * withholds every price.
 */
export function missingProductIds(
  productsById: Map<number, ProductWithPrice> | null,
  productIds: number[]
): number[] {
  if (productsById === null) return [];
  return [...new Set(productIds)].filter((id) => !productsById.has(id));
}

export type GuardedPrice = {
  usd_price: number | null;
  price_recorded_at: string | null;
  /** The price could not be read. Without this, a null price means that there is no current one. */
  price_unavailable: boolean;
};

/**
 * Resolve one product's price against the freshness map.
 *
 * Three cases, and they mean different things: an absent map is a failed
 * lookup and withholds; a product in the map carries the server's verdict, and
 * its date is checked again, because the map can come from a cache; a product
 * missing from a map that loaded is judged against the timestamp each side
 * fetches for missingProductIds, which is null when that lookup failed.
 */
export function pickGuardedPrice(
  productsById: Map<number, ProductWithPrice> | null,
  missingRecordedAt: Map<number, NewestPricedAt> | null,
  productId: number,
  ownPrice: number | null | undefined
): GuardedPrice {
  const guarded = productsById?.get(productId);
  if (guarded) {
    const recordedAt = guarded.price_recorded_at ?? null;
    return toGuardedPrice(
      guarded.usd_price,
      recordedAt === null ? { kind: "none" } : { kind: "timestamp", recordedAt }
    );
  }
  if (productsById === null || missingRecordedAt === null) {
    return toGuardedPrice(ownPrice, { kind: "unavailable" });
  }
  const newest = missingRecordedAt.get(productId);
  return toGuardedPrice(
    ownPrice,
    // Same-read pair from the scoped lookup, so both date and value count.
    newest === undefined
      ? { kind: "timestamp", recordedAt: null }
      : { kind: "snapshot", recordedAt: newest.recordedAt, recordedPrice: newest.usdPrice }
  );
}

function toGuardedPrice(price: number | null | undefined, evidence: PriceEvidence): GuardedPrice {
  const { usdPrice, priceRecordedAt } = resolvePrice(price, evidence);
  return {
    usd_price: usdPrice,
    price_recorded_at: priceRecordedAt,
    price_unavailable: evidence.kind === "unavailable",
  };
}

export function applyGuardedPricesToHoldings(
  holdings: HoldingWithProduct[],
  productsById: Map<number, ProductWithPrice> | null,
  missingRecordedAt: Map<number, NewestPricedAt> | null
): HoldingWithProduct[] {
  return holdings.map((holding) => ({
    ...holding,
    products: {
      ...holding.products,
      ...pickGuardedPrice(
        productsById,
        missingRecordedAt,
        holding.product_id,
        holding.products?.usd_price
      ),
    },
  }));
}

export function applyGuardedPricesToSearchResults<T extends ProductSearchResult>(
  products: T[],
  productsById: Map<number, ProductWithPrice> | null,
  missingRecordedAt: Map<number, NewestPricedAt> | null
): T[] {
  return products.map((product) => ({
    ...product,
    ...pickGuardedPrice(productsById, missingRecordedAt, product.id, product.usd_price),
  }));
}
