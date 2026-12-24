import { resolvePrice } from "./priceGuard";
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

/**
 * Resolve one product's price against the freshness map.
 *
 * Three cases, and they mean different things: an absent map is a failed
 * lookup and withholds; a product in the map already carries the server's
 * verdict; a product missing from a map that loaded is judged against the
 * timestamp each side fetches for missingProductIds.
 */
export function pickGuardedPrice(
  productsById: Map<number, ProductWithPrice> | null,
  missingRecordedAt: Map<number, NewestPricedAt>,
  productId: number,
  ownPrice: number | null | undefined
): { usd_price: number | null; price_recorded_at: string | null } {
  if (productsById === null) {
    // The freshness source itself failed: no verdict was reached.
    const resolved = resolvePrice(ownPrice, { kind: "unavailable" });
    return {
      usd_price: resolved.usdPrice,
      price_recorded_at: resolved.priceRecordedAt,
    };
  }

  const guarded = productsById.get(productId);
  if (guarded === undefined) {
    const newest = missingRecordedAt.get(productId);
    // Same-read pair from the scoped lookup, so both date and value count.
    const resolved = resolvePrice(
      ownPrice,
      newest === undefined
        ? { kind: "timestamp", recordedAt: null }
        : {
            kind: "snapshot",
            recordedAt: newest.recordedAt,
            recordedPrice: newest.usdPrice,
          }
    );
    return {
      usd_price: resolved.usdPrice,
      price_recorded_at: resolved.priceRecordedAt,
    };
  }

  return {
    usd_price: guarded.usd_price ?? null,
    price_recorded_at: guarded.price_recorded_at ?? null,
  };
}

export function applyGuardedPricesToHoldings(
  holdings: HoldingWithProduct[],
  productsById: Map<number, ProductWithPrice> | null,
  missingRecordedAt: Map<number, NewestPricedAt>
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

export function applyGuardedPricesToSearchResults(
  products: ProductSearchResult[],
  productsById: Map<number, ProductWithPrice> | null,
  missingRecordedAt: Map<number, NewestPricedAt>
): ProductSearchResult[] {
  return products.map((product) => ({
    ...product,
    ...pickGuardedPrice(productsById, missingRecordedAt, product.id, product.usd_price),
  }));
}
