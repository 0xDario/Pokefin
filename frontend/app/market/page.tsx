import type { Metadata } from "next";
import MarketView from "../components/MarketView/MarketView";
import CardRinkPromo from "../components/CardRinkPromo";
import { sortProducts } from "../components/ProductPrices/utils/sorting";
import {
  getCachedHistoryMetrics,
  getCachedMarketProductSummaries,
  getCachedVolumeMetrics,
} from "../lib/serverMarketData";
import { toCatalogProducts, toVolumeSummaries, withHistoryMetrics } from "../lib/catalogProjection";

export const metadata: Metadata = {
  title: "Market View",
  description:
    "Compare Pokémon TCG sealed products by price, returns, sales volume and short-term trend in one sortable table.",
};

export default async function MarketPage() {
  const products = await getCachedMarketProductSummaries();
  const [volumeMetrics, historyMetrics] = await Promise.all([
    getCachedVolumeMetrics(),
    getCachedHistoryMetrics(products),
  ]);

  // Only the fields the client tree reads go into the HTML (review F068).
  // The order of rows with the same figure, and of the products of one set.
  const catalogProducts = sortProducts(
    withHistoryMetrics(toCatalogProducts(products), historyMetrics),
    "release_date",
    "desc"
  );
  const catalogVolumeMetrics = toVolumeSummaries(volumeMetrics);

  return (
    <main className="p-3 md:p-6">
      <div className="mb-5 md:mb-6">
        <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-[var(--pf-pokeball)]">
          Pokéfin Market
        </p>
        <h1 className="mt-1 text-2xl md:text-3xl font-extrabold tracking-tight text-slate-900">
          Market View
        </h1>
        <p className="mt-1 text-sm text-slate-600">
          Compare sealed products by price, returns, and short-term trend.
        </p>
      </div>
      <MarketView
        initialProducts={catalogProducts}
        initialVolumeMetrics={catalogVolumeMetrics}
      />
      <CardRinkPromo />
    </main>
  );
}
