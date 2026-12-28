import type {
  MarketHistoryMetrics,
  Product,
  ProductReturnMetrics,
  ProductVolumeMetrics,
  VolumeMetricsSummary,
} from "../components/ProductPrices/types";
import { recordedDayKey } from "./marketMath";
import { hasCurrentPrice } from "./priceGuard";

/**
 * Projections applied at the /prices and /market page boundary (review F068).
 * Both pages hand their data to client components, so every field is
 * serialised into the HTML. These keep only what those trees read; the
 * result is still a valid Product, so the client-fetched full objects remain
 * interchangeable with it.
 *
 * Not applied in serverMarketData: the dashboard needs sets.id (app/page.tsx)
 * and /product/[id] needs the full shape.
 */

function round2(value: number | null): number | null {
  if (value === null || !Number.isFinite(value)) return value;
  const rounded = Math.round(value * 100) / 100;
  // Normalise -0 so a tiny negative return does not render as "-0.00".
  return rounded === 0 ? 0 : rounded;
}

function roundReturns(returns: ProductReturnMetrics): ProductReturnMetrics {
  return {
    "1D": round2(returns["1D"]),
    "7D": round2(returns["7D"]),
    "1M": round2(returns["1M"]),
    "3M": round2(returns["3M"]),
    "6M": round2(returns["6M"]),
    "1Y": round2(returns["1Y"]),
  };
}

/**
 * Drops sku, sets.id, sets.generation_id and generations.id (never read on
 * these pages) and rounds the six returns to 2 dp (they are displayed with
 * toFixed(2)).
 *
 * price_recorded_at is kept whole when the product has NO current price:
 * ProductCard's StalePriceNote (WP07) prints "last recorded <date>" from it.
 * Of a price that is shown only its day is kept, for historyUpToPrice.
 */
export function toCatalogProduct(product: Product): Product {
  const projected: Product = {
    id: product.id,
    usd_price: product.usd_price,
    url: product.url,
    last_updated: product.last_updated,
  };
  if (product.variant !== undefined) projected.variant = product.variant;
  if (product.image_url !== undefined) projected.image_url = product.image_url;
  const recordedAt = hasCurrentPrice(product)
    ? recordedDayKey(product.price_recorded_at) ?? undefined
    : product.price_recorded_at;
  if (recordedAt !== undefined) projected.price_recorded_at = recordedAt;
  if (product.sets !== undefined) {
    const sets = product.sets;
    projected.sets =
      sets === null
        ? null
        : {
            name: sets.name,
            code: sets.code,
            ...(sets.era_number ? { era_number: sets.era_number } : {}),
            release_date: sets.release_date,
            ...(sets.expansion_type !== undefined
              ? { expansion_type: sets.expansion_type }
              : {}),
            ...(sets.generations
              ? { generations: { name: sets.generations.name } }
              : {}),
          };
  }
  if (product.product_types !== undefined) {
    projected.product_types = product.product_types;
  }
  if (product.returns !== undefined) {
    projected.returns =
      product.returns === null ? null : roundReturns(product.returns);
  }
  return projected;
}

export function toCatalogProducts(products: Product[]): Product[] {
  return products.map(toCatalogProduct);
}

/**
 * Adds CAGR, max drawdown, volatility and the last 7 days' prices, rounded as
 * displayed. A product missing from `metrics` is returned unchanged and shows
 * no figures.
 */
export function withHistoryMetrics(
  products: Product[],
  metrics: Record<number, MarketHistoryMetrics>
): Product[] {
  return products.map((product) => {
    const own = metrics[product.id];
    if (!own) return product;
    return {
      ...product,
      historyMetrics: {
        cagr: round2(own.cagr),
        maxDrawdown: round2(own.maxDrawdown),
        volatility30d: round2(own.volatility30d),
        last7Days: own.last7Days,
      },
    };
  });
}

/** Keeps the two volume fields the client trees read. Every row is kept. */
export function toVolumeSummaries(
  metrics: Record<number, ProductVolumeMetrics>
): Record<number, VolumeMetricsSummary> {
  const summaries: Record<number, VolumeMetricsSummary> = {};
  for (const [id, row] of Object.entries(metrics)) {
    summaries[Number(id)] = {
      units_sold_30d: row.units_sold_30d,
      units_sold_prior_30d: row.units_sold_prior_30d,
    };
  }
  return summaries;
}
