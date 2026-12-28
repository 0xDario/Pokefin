import type { Metadata } from "next";
import CompareDashboard from "./CompareDashboard";
import { toMarketProducts } from "./marketProducts";
import { getCachedMarketProductSummaries } from "../lib/serverMarketData";
import { logCaughtError } from "../lib/logger";

export const metadata: Metadata = {
  title: "Seller Tools",
  description:
    "Upload a Shopify export and compare your store prices against the Pokémon sealed product market.",
};

/**
 * Server-fed like /market (review F143): the catalog comes from the shared
 * server cache instead of each browser running get_market_product_summaries.
 * The page is ISR: it inherits the caches' period and is refreshed when there are
 * new prices (server/expireMarketData.ts).
 */
export default async function ComparePage() {
  // Caught so a failed read degrades to the browser fetch instead of failing
  // the build or the regeneration.
  const products = await getCachedMarketProductSummaries().catch((error: unknown) => {
    logCaughtError("compare_initial_products_failed", error);
    return null;
  });

  return (
    <CompareDashboard
      // No catalog at all (failed read, or the empty WP00 stub): let the
      // browser try. A real catalog always has rows.
      initialMarketProducts={
        products && products.length > 0 ? toMarketProducts(products) : undefined
      }
    />
  );
}
