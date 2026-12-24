"use client";

import { useDeferredValue, useEffect, useMemo, useState } from "react";
import CurrencySelector from "../components/ProductPrices/controls/CurrencySelector";
import { useCurrency } from "../context/CurrencyContext";
import { fetchMarketProductsClient } from "../lib/clientMarketData";
import { logCaughtError } from "../lib/logger";
import { utcMidnightMs } from "../lib/marketPulse";
import SortableTable, { type SortState } from "../components/SortableTable/SortableTable";
import { buildMarketProductMap, type MarketProduct } from "./marketProducts";
import { parseShopifyCsv, type ShopifyProduct } from "./shopifyCsv";
import {
  buildComparisonRows,
  filterComparisonRows,
  summarizeComparison,
} from "./compareMath";
import {
  buildCompareColumns,
  buildMarketMarginColumns,
  buildShopifyMarginColumns,
  compareTitles,
  comparisonRowKey,
  comparisonSortValue,
  createFormatCad,
  type CompareSortKey,
  type MarketMarginSortKey,
  type ShopifyMarginSortKey,
} from "./compareColumns";
import CompareTabs, {
  COMPARE_TABS,
  comparePanelDomId,
  compareTabDomId,
  type CompareTabId,
} from "./CompareTabs";

const MARKET_DATA_UNAVAILABLE =
  "We couldn't load current market prices. Refresh the page to try again.";

type CompareDashboardProps = {
  /**
   * sku map built on the server (buildMarketProductMap). Absent when the
   * server had no catalog (failed read or empty stub): fetched in the
   * browser. Present but empty means "the catalog has no sku products", which
   * a browser fetch would not change.
   */
  initialMarketProducts?: Record<string, MarketProduct>;
};

export default function CompareDashboard({ initialMarketProducts }: CompareDashboardProps) {
  const { currency, exchangeRate, exchangeRateStatus } = useCurrency();
  // The store's prices are CAD, so without a rate that is what they stay in.
  const displayCurrency = exchangeRate === null ? "CAD" : currency;
  const [shopifyProducts, setShopifyProducts] = useState<
    Record<string, ShopifyProduct>
  >({});
  // page.tsx passes undefined when it had no catalog at all (the stub build,
  // or the summaries failed), so only then does the browser fetch. Do not
  // gate on the map being empty: a catalog with no sku products legitimately
  // builds {}, and refetching it in every browser would bring back F143.
  const needsProducts = initialMarketProducts === undefined;

  const [marketProducts, setMarketProducts] = useState<
    Record<string, MarketProduct>
  >(() => initialMarketProducts ?? {});
  const [loadingMarket, setLoadingMarket] = useState(needsProducts);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState("");
  const [usdColumnOn, setUsdColumnOn] = useState(false);
  const [thresholdPct, setThresholdPct] = useState(5);
  const [activeTab, setActiveTab] = useState<CompareTabId>("comparison");

  const [compareSort, setCompareSort] = useState<SortState<CompareSortKey>>({
    key: "differencePct",
    direction: "asc",
  });
  const [shopifyMarginSort, setShopifyMarginSort] = useState<
    SortState<ShopifyMarginSortKey>
  >({ key: "shopifyMargin", direction: "asc" });
  const [marketMarginSort, setMarketMarginSort] = useState<
    SortState<MarketMarginSortKey>
  >({ key: "marketMargin", direction: "asc" });

  useEffect(() => {
    if (!needsProducts) return;

    let cancelled = false;

    const fetchMarketData = async () => {
      try {
        const productData = await fetchMarketProductsClient();
        if (cancelled) return;
        setMarketProducts(buildMarketProductMap(productData));
      } catch (err: unknown) {
        if (cancelled) return;
        // Never show err.message: it carries PostgREST / fetch wording.
        logCaughtError("compare_market_data_failed", err);
        setErrorMessage(MARKET_DATA_UNAVAILABLE);
      } finally {
        if (!cancelled) setLoadingMarket(false);
      }
    };

    fetchMarketData();

    return () => {
      cancelled = true;
    };
  }, [needsProducts]);

  const comparisonRows = useMemo(
    () =>
      buildComparisonRows(
        shopifyProducts,
        marketProducts,
        exchangeRate,
        utcMidnightMs()
      ),
    [shopifyProducts, marketProducts, exchangeRate]
  );

  // The input renders `searchTerm` (urgent), the tables key off the deferred
  // copy, so typing never waits on filtering, sorting and laying out ~300
  // rows (F074). SortableTable is memoised, so the urgent render skips it.
  const deferredSearchTerm = useDeferredValue(searchTerm);
  const isFiltering = deferredSearchTerm !== searchTerm;

  const filteredRows = useMemo(
    () => filterComparisonRows(comparisonRows, deferredSearchTerm),
    [comparisonRows, deferredSearchTerm]
  );

  const summaryStats = useMemo(
    () => summarizeComparison(comparisonRows, thresholdPct),
    [comparisonRows, thresholdPct]
  );

  // The extra column repeats the market price in USD next to CAD. Without a
  // rate it is the only market price there is.
  const showUsd = exchangeRate === null || (displayCurrency === "CAD" && usdColumnOn);
  const formatCad = useMemo(
    () => createFormatCad(displayCurrency, exchangeRate),
    [displayCurrency, exchangeRate]
  );
  const compareColumns = useMemo(
    () => buildCompareColumns({ formatCad, showUsd, thresholdPct }),
    [formatCad, showUsd, thresholdPct]
  );
  const shopifyMarginColumns = useMemo(
    () => buildShopifyMarginColumns({ formatCad }),
    [formatCad]
  );
  const marketMarginColumns = useMemo(
    () => buildMarketMarginColumns({ formatCad, showUsd }),
    [formatCad, showUsd]
  );

  const activeTabMeta =
    COMPARE_TABS.find((tab) => tab.id === activeTab) ?? COMPARE_TABS[0];

  // Why the table is empty; only shown when it is.
  const emptyMessage =
    fileName === null
      ? "Upload a Shopify CSV to see matched products."
      : loadingMarket
      ? "Loading market data…"
      : comparisonRows.length > 0
      ? "No matched product fits your search."
      : Object.keys(marketProducts).length === 0
      ? MARKET_DATA_UNAVAILABLE
      : "None of the SKUs in this file match a product with a current market price.";

  const handleCsvUpload = async (file: File) => {
    const text = await file.text();
    const { products, error } = parseShopifyCsv(text);
    if (error) {
      setErrorMessage(error);
      setShopifyProducts({});
      setFileName(null);
      return;
    }
    setErrorMessage(null);
    setShopifyProducts(products);
    setFileName(file.name);
  };

  return (
    <main className="min-h-screen bg-[var(--pf-bg)]">
      <div className="mx-auto max-w-[96rem] space-y-8 px-4 py-6 sm:px-6 lg:px-8">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-[var(--pf-pokeball)]">
            Pokéfin Tools
          </p>
          <h1 className="mt-1 text-2xl md:text-3xl font-extrabold tracking-tight text-slate-900">
            Seller Tools
          </h1>
          <p className="mt-1 text-sm text-slate-600">
            Upload your Shopify export and compare your store prices against the market. Pricing and margin insights surface in sortable tables. The prices and costs in the export are read as Canadian dollars.
          </p>
        </div>
        <div className="rounded-2xl bg-white p-6 shadow-sm ring-1 ring-slate-200">
          <div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
            <div>
              <CurrencySelector value={displayCurrency} />
              {exchangeRateStatus === "unavailable" && (
                <p role="status" className="mt-2 text-xs font-medium text-amber-800">
                  We could not get the exchange rate, so market prices are in US dollars and cannot
                  be compared with your CAD prices for now.
                </p>
              )}
              {loadingMarket && <p className="mt-2 text-xs text-slate-500">Loading market data…</p>}
            </div>
            <div className="flex flex-col gap-2">
              <label className="relative flex w-full cursor-pointer flex-col gap-1 rounded-xl border border-dashed border-slate-300 bg-white px-4 py-3 text-sm text-slate-600 transition hover:border-slate-400 focus-within:ring-2 focus-within:ring-[var(--pf-pokeblue)]">
                <span className="font-semibold text-slate-700">
                  Upload Shopify CSV
                </span>
                <span className="text-xs">
                  {fileName ?? "Choose products_export.csv"}
                </span>
                <input
                  type="file"
                  accept=".csv"
                  className="sr-only"
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    if (file) handleCsvUpload(file);
                    // So a corrected file under the same name counts as a change.
                    event.target.value = "";
                  }}
                />
              </label>
              <div className="flex items-center justify-between gap-3">
                {/* Hidden, not removed, when it adds nothing: a USD visitor's page
                    must not move when it switches from the shared CAD one. */}
                <button
                  type="button"
                  onClick={() => setUsdColumnOn((prev) => !prev)}
                  className={`rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:border-slate-300 ${
                    exchangeRate === null || displayCurrency === "USD" ? "invisible" : ""
                  }`}
                >
                  {usdColumnOn ? "Hide USD column" : "Show USD column"}
                </button>
                <label className="flex items-center gap-2 text-xs font-semibold text-slate-600">
                  Threshold %
                  <input
                    type="number"
                    min={0}
                    step={0.5}
                    value={thresholdPct}
                    onChange={(event) =>
                      setThresholdPct(Number(event.target.value) || 0)
                    }
                    className="w-16 rounded-md border border-slate-200 bg-white px-2 py-1 text-xs text-slate-700"
                  />
                </label>
              </div>
            </div>
          </div>
          {errorMessage && (
            <div className="mt-4 rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
              {errorMessage}
            </div>
          )}
        </div>

        <div className="grid gap-4 md:grid-cols-5">
          {[
            { label: "Matched", value: summaryStats.total },
            { label: "Below Threshold", value: summaryStats.below },
            { label: "Above Threshold", value: summaryStats.above },
            { label: "Within Threshold", value: summaryStats.ok },
            { label: "Missing Cost", value: summaryStats.missingCost },
          ].map((item) => (
            <div
              key={item.label}
              className="rounded-xl bg-white p-4 shadow-sm ring-1 ring-slate-200"
            >
              <p className="text-xs uppercase tracking-wide text-slate-500">
                {item.label}
              </p>
              <p className="mt-2 text-2xl font-semibold text-slate-900">
                {item.value}
              </p>
            </div>
          ))}
        </div>

        <section className="flex flex-col gap-4 rounded-2xl bg-white p-6 shadow-sm ring-1 ring-slate-200">
          <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
            <CompareTabs active={activeTab} onChange={setActiveTab} />
            <input
              type="text"
              placeholder="Search SKU or title"
              aria-label="Search by SKU or title"
              value={searchTerm}
              onChange={(event) => setSearchTerm(event.target.value)}
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 shadow-sm focus:border-slate-300 focus:outline-none focus:ring-2 focus:ring-[var(--pf-pokeblue)] md:w-64"
            />
          </div>

          <div
            role="tabpanel"
            id={comparePanelDomId(activeTab)}
            aria-labelledby={compareTabDomId(activeTab)}
            tabIndex={0}
          >
            <h2 className="text-lg font-semibold text-slate-900">
              {activeTabMeta.title}
            </h2>
            <p className="text-xs text-slate-500">{activeTabMeta.description}</p>
            <div
              aria-busy={isFiltering}
              className={`mt-4 transition-opacity ${isFiltering ? "opacity-60" : ""}`}
            >
              {activeTab === "comparison" && (
                <SortableTable
                  caption="Shopify prices compared with market prices"
                  rows={filteredRows}
                  columns={compareColumns}
                  sort={compareSort}
                  onSortChange={setCompareSort}
                  sortValue={comparisonSortValue}
                  rowKey={comparisonRowKey}
                  compareStrings={compareTitles}
                  emptyMessage={emptyMessage}
                  minWidthClassName={showUsd ? "min-w-[64rem]" : "min-w-[57rem]"}
                />
              )}
              {activeTab === "shopify-margin" && (
                <SortableTable
                  caption="Shopify margin by product"
                  rows={filteredRows}
                  columns={shopifyMarginColumns}
                  sort={shopifyMarginSort}
                  onSortChange={setShopifyMarginSort}
                  sortValue={comparisonSortValue}
                  rowKey={comparisonRowKey}
                  compareStrings={compareTitles}
                  emptyMessage={emptyMessage}
                  minWidthClassName="min-w-[44rem]"
                />
              )}
              {activeTab === "market-margin" && (
                <SortableTable
                  caption="Market margin by product"
                  rows={filteredRows}
                  columns={marketMarginColumns}
                  sort={marketMarginSort}
                  onSortChange={setMarketMarginSort}
                  sortValue={comparisonSortValue}
                  rowKey={comparisonRowKey}
                  compareStrings={compareTitles}
                  emptyMessage={emptyMessage}
                  minWidthClassName={showUsd ? "min-w-[67rem]" : "min-w-[60rem]"}
                />
              )}
            </div>
          </div>
        </section>
      </div>
    </main>
  );
}
