"use client";

import { useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { EarlyClickRecorder, replayEarlyClicks } from "../components/EarlyClicks";
import { ExchangeRate } from "../components/ProductPrices/controls/CurrencySelector";
import { useEarlyInput } from "../components/ui/useEarlyInput";
import { useCurrency } from "../context/CurrencyContext";
import { fetchMarketProductsClient } from "../lib/clientMarketData";
import { useNewestProducts } from "../lib/newestProducts";
import { formatInteger } from "../lib/format";
import { logCaughtError } from "../lib/logger";
import { utcMidnightMs } from "../lib/marketPulse";
import { compareSortValues } from "../lib/sorting";
import SortableTable, { type SortState } from "../components/SortableTable/SortableTable";
import { toMarketProducts, type MarketProduct } from "./marketProducts";
import {
  buildComparisonRows,
  createRowMatcher,
  filterComparisonRows,
  plainSuggestions,
  summarizeComparison,
  type ComparisonRow,
} from "./compareMath";
import {
  buildCompareColumns,
  buildMarketMarginColumns,
  buildNotComparedColumns,
  buildShopifyMarginColumns,
  compareTitles,
  comparisonRowKey,
  comparisonSortValue,
  createCadFormat,
  type CompareSortKey,
  type MarketMarginSortKey,
  type NotComparedSortKey,
  type ShopifyMarginSortKey,
} from "./compareColumns";
import CompareTabs, {
  COMPARE_TABS,
  comparePanelDomId,
  compareTabDomId,
} from "./CompareTabs";
import ProductPicker from "./ProductPicker";
import {
  PAGE_ROWS,
  acceptTogether,
  setPicks,
  setSort,
  undoAcceptTogether,
  updateSellerSession,
  useSellerSession,
} from "./sellerSession";
import SettledStatus from "./SettledStatus";
import SkuListButton from "./SkuListButton";
import UploadBox from "./UploadBox";
import UploadSummary from "./UploadSummary";
import { useFocusAfterRowLeaves } from "./useFocusAfterRowLeaves";

const SMALL_BUTTON =
  "rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:border-slate-400";
const NO_PRODUCTS: MarketProduct[] = [];

// Module scope, so the memoised tables see the same functions on every render.
const sortComparison = (sort: SortState<CompareSortKey>) => setSort("comparison", sort);
const sortShopifyMargin = (sort: SortState<ShopifyMarginSortKey>) => setSort("shopifyMargin", sort);
const sortMarketMargin = (sort: SortState<MarketMarginSortKey>) => setSort("marketMargin", sort);
const sortNotCompared = (sort: SortState<NotComparedSortKey>) => setSort("notCompared", sort);

type CompareDashboardProps = {
  /**
   * The catalogue read on the server (toMarketProducts). Absent when the server
   * had none (failed read or empty stub): fetched in the browser.
   */
  initialMarketProducts?: MarketProduct[];
};

/** The catalogue: from the server, or else fetched here, with a way to try again. */
function useMarketProducts(initial: MarketProduct[] | undefined) {
  const [fetched, setFetched] = useState<MarketProduct[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const needed = initial === undefined && fetched === null;
  const newest = useNewestProducts();
  const renewed = useMemo(() => (newest ? toMarketProducts(newest) : null), [newest]);

  useEffect(() => {
    if (!needed) return;
    let cancelled = false;
    fetchMarketProductsClient()
      .then((products) => {
        if (products.length === 0) throw new Error("The catalogue came back empty.");
        if (!cancelled) setFetched(toMarketProducts(products));
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        // Never show err.message: it carries PostgREST / fetch wording.
        logCaughtError("compare_market_data_failed", err);
        setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [needed, attempt]);

  return {
    /** null while there is no catalogue. */
    products: renewed ?? initial ?? fetched,
    failed: needed && failed,
    retry: () => {
      setFailed(false);
      setAttempt((count) => count + 1);
    },
  };
}

export default function CompareDashboard({ initialMarketProducts }: CompareDashboardProps) {
  const { currency, exchangeRate, exchangeRateStatus } = useCurrency();
  // The store's prices are CAD, so without a rate that is what they stay in.
  const displayCurrency = exchangeRate === null ? "CAD" : currency;
  const market = useMarketProducts(initialMarketProducts);
  const { upload, picks, acceptedTogether, search, thresholdPct, usdColumnOn, tab, shownRows, sorts } = useSellerSession();
  const [choosing, setChoosing] = useState<number | null>(null);
  const mainRef = useRef<HTMLElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const tablesRef = useRef<HTMLElement>(null);
  const acceptAllRef = useRef<HTMLButtonElement>(null);
  const undoRef = useRef<HTMLButtonElement>(null);
  const rememberRow = useFocusAfterRowLeaves(tablesRef, picks);

  // The buttons and fields are on screen before they work.
  useLayoutEffect(() => replayEarlyClicks(mainRef.current), []);
  // How often the visitor changed the search. A new file and a click that lead
  // to another tab empty it too, and are announced themselves.
  const [searches, setSearches] = useState(0);
  const searchFor = (text: string) => {
    updateSellerSession({ search: text });
    setSearches((count) => count + 1);
  };
  // Changes together with the rows below, which can be a moment behind.
  const settledSearches = useDeferredValue(searches);
  useEarlyInput(searchRef, searchFor);

  // A reload or a closed tab forgets the file and every choice made for it.
  const hasChoices = Object.keys(picks).length > 0;
  useEffect(() => {
    if (!hasChoices) return;
    const ask = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [hasChoices]);

  const matchRows = useMemo(
    () => (market.products ? createRowMatcher(market.products) : null),
    [market.products]
  );
  const matches = useMemo(
    () => (upload && matchRows ? matchRows(upload.rows, picks) : []),
    [matchRows, upload, picks]
  );
  const allRows = useMemo(
    () => buildComparisonRows(matches, exchangeRate, utcMidnightMs()),
    [matches, exchangeRate]
  );
  const comparedRows = useMemo(() => allRows.filter((row) => row.status === "compared"), [allRows]);
  const summaryStats = useMemo(
    () => summarizeComparison(comparedRows, thresholdPct),
    [comparedRows, thresholdPct]
  );
  const tabRows = useMemo(() => {
    if (tab === "not-compared") return allRows.filter((row) => row.status !== "compared");
    if (tab === "shopify-margin") return allRows.filter((row) => row.shopifyPrice !== null);
    return comparedRows;
  }, [tab, allRows, comparedRows]);

  // The input renders `search` (urgent), the tables key off the deferred
  // copy, so typing never waits on filtering, sorting and laying out the
  // rows (F074). SortableTable is memoised, so the urgent render skips it.
  const deferredSearch = useDeferredValue(search);
  const isFiltering = deferredSearch !== search;
  const filteredRows = useMemo(
    () => filterComparisonRows(tabRows, deferredSearch),
    [tabRows, deferredSearch]
  );
  // Only what the search leaves in the table: nobody should agree to rows they cannot see.
  const suggestions = tab === "not-compared" ? plainSuggestions(filteredRows) : [];
  const activeSort = {
    comparison: sorts.comparison,
    "shopify-margin": sorts.shopifyMargin,
    "market-margin": sorts.marketMargin,
    "not-compared": sorts.notCompared,
  }[tab];
  // Sorted before the cut, so the first rows shown are the first of the file.
  const visibleRows = useMemo(() => {
    if (filteredRows.length <= shownRows) return filteredRows;
    const { key, direction } = activeSort;
    return [...filteredRows]
      .sort((a, b) =>
        compareSortValues(comparisonSortValue(a, key), comparisonSortValue(b, key), direction, compareTitles)
      )
      .slice(0, shownRows);
  }, [filteredRows, shownRows, activeSort]);

  // The extra column repeats the market price in USD next to CAD. Without a
  // rate it is the only market price there is.
  const showUsd = exchangeRate === null || (displayCurrency === "CAD" && usdColumnOn);
  const money = useMemo(
    () => createCadFormat(displayCurrency, exchangeRate),
    [displayCurrency, exchangeRate]
  );
  const columns = useMemo(() => {
    const onChoose = (row: ComparisonRow) => {
      rememberRow();
      setChoosing(row.line);
    };
    const onAccept = (row: ComparisonRow) => {
      rememberRow();
      if (row.product) setPicks({ [row.row.key]: row.product.id });
    };
    return {
      comparison: buildCompareColumns({ money, showUsd, thresholdPct, onChoose }),
      shopifyMargin: buildShopifyMarginColumns({ money, onChoose }),
      marketMargin: buildMarketMarginColumns({ money, showUsd, onChoose }),
      notCompared: buildNotComparedColumns({ money, onChoose, onAccept }),
    };
  }, [money, showUsd, thresholdPct, rememberRow]);

  const activeTabMeta = COMPARE_TABS.find(({ id }) => id === tab) ?? COMPARE_TABS[0];
  const chosenRow = choosing === null ? undefined : allRows.find((row) => row.line === choosing);
  const notCompared = allRows.length - comparedRows.length;

  // Why the table is empty; only shown when it is.
  const emptyMessage = !upload
    ? "Upload a Shopify CSV to see matched products."
    : !market.products
    ? market.failed
      ? "Your file is loaded. It will be compared once market prices load."
      : "Loading market data…"
    : tabRows.length > 0
    ? "No row fits your search."
    : tab === "not-compared"
    ? "Every row of your file is compared."
    : tab === "shopify-margin"
    ? "No row of your file has a price we could read."
    : "No row is compared yet. The Not compared tab says why, row by row.";

  const table = {
    rows: visibleRows,
    sortValue: comparisonSortValue,
    rowKey: comparisonRowKey,
    compareStrings: compareTitles,
    emptyMessage,
  };

  const showNotCompared = () => {
    flushSync(() => updateSellerSession({ tab: "not-compared", search: "", shownRows: PAGE_ROWS }));
    // The button that was pressed scrolls out of sight. The tab says what opened.
    document.getElementById(compareTabDomId("not-compared"))?.focus({ preventScroll: true });
    // scrollIntoView is missing in jsdom, hence the optional call.
    tablesRef.current?.scrollIntoView?.({ block: "start" });
  };

  const showMore = () => {
    flushSync(() => updateSellerSession({ shownRows: shownRows + PAGE_ROWS }));
    if (shownRows + PAGE_ROWS < filteredRows.length) return;
    // The button went away with the last rows. Go on with the first of those.
    const firstNew = tablesRef.current?.querySelectorAll<HTMLElement>("tbody tr")[shownRows];
    if (!firstNew) return;
    firstNew.tabIndex = -1;
    firstNew.focus();
  };

  return (
    <main ref={mainRef} data-personal={upload !== null || undefined} className="min-h-screen bg-[var(--pf-bg)]">
      <EarlyClickRecorder />
      <div className="mx-auto max-w-[96rem] space-y-6 px-4 py-6 sm:px-6 lg:px-8 print:px-0">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-[var(--pf-pokeball)]">
            Pokéfin Tools
          </p>
          <h1 className="mt-1 text-2xl md:text-3xl font-extrabold tracking-tight text-slate-900">
            Seller Tools
          </h1>
          <p className="mt-1 max-w-3xl text-sm text-slate-600">
            Upload your Shopify product export and compare your store prices and costs with the
            market. We match each row to a product by SKU, or by its title when the SKU is your own.
            Prices and costs in the file are read as Canadian dollars.
          </p>
        </div>

        <div className="rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200 sm:p-6">
          <div className="grid gap-6 lg:grid-cols-2">
            <UploadBox upload={upload} />
            <div className="space-y-4">
              <div>
                <ExchangeRate />
                {exchangeRateStatus === "unavailable" && (
                  <p role="status" className="mt-2 text-xs font-medium text-amber-800">
                    We could not get the exchange rate, so market prices are in US dollars and cannot
                    be compared with your CAD prices for now.
                  </p>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <ThresholdInput value={thresholdPct} />
                {/* Hidden, not removed, when it adds nothing: a USD visitor's page
                    must not move when it switches from the shared CAD one. */}
                <button
                  type="button"
                  onClick={() => updateSellerSession({ usdColumnOn: !usdColumnOn })}
                  className={`rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:border-slate-400 ${
                    exchangeRate === null || displayCurrency === "USD" ? "invisible" : ""
                  }`}
                >
                  {usdColumnOn ? "Hide USD column" : "Show USD column"}
                </button>
              </div>
              <SkuListButton products={market.products} />
            </div>
          </div>
          {!market.products &&
            (market.failed ? (
              <div
                role="alert"
                className="mt-4 flex flex-wrap items-center gap-3 rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700"
              >
                <span>
                  {`We could not load current market prices, so nothing can be compared yet.${
                    upload ? " Your file is kept." : ""
                  }`}
                </span>
                <button
                  type="button"
                  onClick={market.retry}
                  className="rounded-lg border border-rose-300 bg-white px-3 py-1.5 font-semibold text-rose-700 hover:border-rose-400"
                >
                  Try again
                </button>
              </div>
            ) : (
              <p role="status" className="mt-4 text-sm text-slate-600">
                Loading market data…
              </p>
            ))}
          {upload && market.products && (
            <UploadSummary upload={upload} rows={allRows} onShowNotCompared={showNotCompared} />
          )}
        </div>

        <SettledStatus
          cause={thresholdPct}
          about={comparedRows}
          text={
            upload && market.products
              ? `${formatInteger(summaryStats.below)} below, ${formatInteger(summaryStats.above)} above and ${formatInteger(summaryStats.ok)} within the threshold.`
              : ""
          }
        />
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-5 md:gap-4">
          {[
            { label: "Compared", value: summaryStats.total },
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
                {/* Zero would be a result. Before a comparison there is none. */}
                {upload && market.products ? formatInteger(item.value) : "\u2014"}
              </p>
            </div>
          ))}
        </div>

        <section
          ref={tablesRef}
          className="flex flex-col gap-4 rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200 sm:p-6 print:px-0"
        >
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <CompareTabs
              active={tab}
              onChange={(next) => updateSellerSession({ tab: next, shownRows: PAGE_ROWS })}
              notComparedCount={upload && market.products ? notCompared : null}
            />
            <input
              ref={searchRef}
              type="text"
              placeholder="Search SKU or title"
              aria-label="Search by SKU or title"
              value={search}
              onChange={(event) => searchFor(event.target.value)}
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 shadow-sm focus:border-slate-300 focus:outline-hidden focus:ring-2 focus:ring-[var(--pf-pokeblue)] lg:w-64"
            />
          </div>

          <SettledStatus
            cause={settledSearches}
            about={tabRows}
            text={
              filteredRows.length === 0
                ? emptyMessage
                : `${formatInteger(filteredRows.length)} ${filteredRows.length === 1 ? "row" : "rows"} found`
            }
          />
          <div
            role="tabpanel"
            id={comparePanelDomId(tab)}
            aria-labelledby={compareTabDomId(tab)}
            tabIndex={0}
          >
            <h2 className="text-lg font-semibold text-slate-900">
              {activeTabMeta.title}
            </h2>
            <p className="text-xs text-slate-500">{activeTabMeta.description}</p>
            {suggestions.length > 1 && (
              <button
                ref={acceptAllRef}
                type="button"
                onClick={() => {
                  // This button goes away with its rows, and the undo takes its
                  // place. At once, so that the next key press reaches it.
                  flushSync(() =>
                    acceptTogether(Object.fromEntries(suggestions.map((row) => [row.row.key, row.product!.id])))
                  );
                  undoRef.current?.focus();
                }}
                className={`mt-3 ${SMALL_BUTTON}`}
              >
                {deferredSearch.trim()
                  ? `Say yes to the ${formatInteger(suggestions.length)} suggestions found`
                  : `Say yes to all ${formatInteger(suggestions.length)} suggestions`}
              </button>
            )}
            {acceptedTogether && (
              <p role="status" className="mt-3 flex flex-wrap items-center gap-3 text-sm text-slate-700">
                <span>{`You said yes to ${formatInteger(Object.keys(acceptedTogether).length)} suggestions.`}</span>
                <button
                  ref={undoRef}
                  type="button"
                  onClick={() => {
                    flushSync(undoAcceptTogether);
                    (acceptAllRef.current ?? document.getElementById(comparePanelDomId(tab)))?.focus();
                  }}
                  className={SMALL_BUTTON}
                >
                  Undo
                </button>
              </p>
            )}
            {/* The columns end at the edge of a phone as if there were no more. */}
            {visibleRows.length > 0 && (
              <p className="mt-3 text-xs font-medium text-slate-600 md:hidden print:hidden">
                Swipe the table sideways to see every column.
              </p>
            )}
            <div
              aria-busy={isFiltering}
              className={`mt-4 transition-opacity ${isFiltering ? "opacity-60" : ""}`}
            >
              {tab === "comparison" && (
                <SortableTable
                  {...table}
                  caption="Shopify prices compared with market prices"
                  columns={columns.comparison}
                  sort={sorts.comparison}
                  onSortChange={sortComparison}
                  minWidthClassName={showUsd ? "min-w-[68rem]" : "min-w-[61rem]"}
                />
              )}
              {tab === "shopify-margin" && (
                <SortableTable
                  {...table}
                  caption="Shopify margin by product"
                  columns={columns.shopifyMargin}
                  sort={sorts.shopifyMargin}
                  onSortChange={sortShopifyMargin}
                  minWidthClassName="min-w-[48rem]"
                />
              )}
              {tab === "market-margin" && (
                <SortableTable
                  {...table}
                  caption="Market margin by product"
                  columns={columns.marketMargin}
                  sort={sorts.marketMargin}
                  onSortChange={sortMarketMargin}
                  minWidthClassName={showUsd ? "min-w-[71rem]" : "min-w-[64rem]"}
                />
              )}
              {tab === "not-compared" && (
                <SortableTable
                  {...table}
                  caption="Rows of your file that are not compared, and why"
                  columns={columns.notCompared}
                  sort={sorts.notCompared}
                  onSortChange={sortNotCompared}
                  minWidthClassName="min-w-[43rem]"
                />
              )}
              {filteredRows.length > visibleRows.length && (
                <div className="mt-3 flex flex-wrap items-center justify-center gap-3 text-sm text-slate-600">
                  <span>
                    {`Showing ${formatInteger(visibleRows.length)} of ${formatInteger(filteredRows.length)} rows`}
                  </span>
                  <button
                    type="button"
                    onClick={showMore}
                    className={SMALL_BUTTON}
                  >
                    Show {PAGE_ROWS} more
                  </button>
                </div>
              )}
            </div>
          </div>
        </section>
      </div>

      {chosenRow && (
        <ProductPicker
          key={chosenRow.line}
          row={chosenRow}
          products={market.products ?? NO_PRODUCTS}
          picked={picks[chosenRow.row.key] !== undefined}
          onPick={(choice) => {
            setPicks({ [chosenRow.row.key]: choice });
            setChoosing(null);
          }}
          onClose={() => setChoosing(null)}
        />
      )}
    </main>
  );
}

/**
 * How far from the market still counts as "within". The box keeps what is typed,
 * so it can be emptied; the tables use the last valid number.
 */
function ThresholdInput({ value }: { value: number }) {
  const [draft, setDraft] = useState<string | null>(null);
  const fieldRef = useRef<HTMLInputElement>(null);
  const accept = (typed: string): boolean => {
    const text = typed.replace(",", ".");
    // No letters and no minus sign: a threshold is a distance.
    if (!/^\d{0,4}(\.\d{0,2})?$/.test(text)) return false;
    setDraft(text);
    if (/\d/.test(text)) updateSellerSession({ thresholdPct: Number(text) });
    return true;
  };
  useEarlyInput(fieldRef, (typed) => {
    // The box must not go on showing what does not count.
    if (!accept(typed)) setDraft(String(value));
  });
  return (
    <label className="flex items-center gap-2 text-xs font-semibold text-slate-600">
      Threshold %
      <input
        ref={fieldRef}
        type="text"
        inputMode="decimal"
        value={draft ?? String(value)}
        onChange={(event) => accept(event.target.value)}
        onBlur={() => setDraft(null)}
        className="w-16 rounded-md border border-slate-300 bg-white px-2 py-1 text-xs text-slate-700"
      />
    </label>
  );
}
