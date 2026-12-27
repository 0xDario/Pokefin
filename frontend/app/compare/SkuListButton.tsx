"use client";

import { PUBLIC_ORIGIN } from "../lib/site";
import { buildSkuListCsv, type MarketProduct } from "./marketProducts";

/** Downloads the catalogue with our SKUs, so a seller can make every match certain. */
export default function SkuListButton({ products }: { products: MarketProduct[] | null }) {
  const download = () => {
    if (!products) return;
    const blob = new Blob([buildSkuListCsv(products, PUBLIC_ORIGIN)], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "pokefin-skus.csv";
    link.click();
    // Safari reads the address after the click has returned.
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  };

  // A new product has none until generate_skus.py --apply has run.
  const withoutSku = products?.filter((product) => !product.sku).length ?? 0;

  return (
    <div className="text-xs text-slate-600">
      <button
        type="button"
        onClick={download}
        disabled={!products}
        className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:border-slate-400 disabled:cursor-not-allowed disabled:opacity-60"
      >
        Download our SKU list (CSV)
      </button>
      <p className="mt-1.5">
        Every product we track, with its SKU. Use these SKUs in your store and no row depends on its
        title.
      </p>
      {withoutSku > 0 && (
        <p className="mt-1.5">
          {withoutSku === 1
            ? "1 new product has no SKU yet and is not in the list."
            : `${withoutSku} new products have no SKU yet and are not in the list.`}
        </p>
      )}
    </div>
  );
}
