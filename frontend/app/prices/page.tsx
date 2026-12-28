import type { Metadata } from "next";
import ProductPrices from "../components/ProductPrices/index";
import CardRinkPromo from "../components/CardRinkPromo";
import {
  getCachedMarketProductSummaries,
  getCachedVolumeMetrics,
} from "../lib/serverMarketData";
import { toCatalogProducts, toVolumeSummaries } from "../lib/catalogProjection";
import { formatInteger } from "../lib/format";

export const metadata: Metadata = {
  title: "Sealed Product Prices",
  description:
    "Current market prices for every tracked Pokémon TCG sealed product, from booster boxes to Elite Trainer Boxes, updated daily from TCGplayer.",
};

export default async function PricesPage() {
  const [products, volumeMetrics] = await Promise.all([
    getCachedMarketProductSummaries(),
    getCachedVolumeMetrics(),
  ]);

  // Only the fields the client tree reads go into the HTML (review F068).
  const catalogProducts = toCatalogProducts(products);
  const catalogVolumeMetrics = toVolumeSummaries(volumeMetrics);

  return (
    <main className="p-3 md:p-6">
      <div className="mb-5 md:mb-6">
        <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-[var(--pf-pokeball)]">
          Pokéfin Market
        </p>
        <h1 className="mt-1 text-2xl md:text-3xl font-extrabold tracking-tight text-slate-900">
          Sealed Product Price Catalog
        </h1>
        <p className="mt-1 text-sm text-slate-600">
          {`${formatInteger(products.length)} products tracked · prices updated daily from TCGplayer.`}
        </p>
      </div>
      <ProductPrices
        initialProducts={catalogProducts}
        initialVolumeMetrics={catalogVolumeMetrics}
      />

      <CardRinkPromo />
    </main>
  );
}
