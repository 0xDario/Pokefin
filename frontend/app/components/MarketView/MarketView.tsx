"use client";

import {
  Suspense,
  useCallback,
  useDeferredValue,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import ControlBar from "../ProductPrices/controls/ControlBar";
import { ReturnsCurrencyNote } from "../ProductPrices/controls/CurrencySelector";
import { useProductData } from "../ProductPrices/hooks/useProductData";
import { useCurrency } from "../../context/CurrencyContext";
import { getCardHeights, rememberCardHeights } from "../ProductPrices/utils/cardHeights";
import { useVolumeMetrics } from "../ProductPrices/hooks/useVolumeMetrics";
import SalesFiguresNotice from "../ProductPrices/shared/SalesFiguresNotice";
import { utcMidnightMs } from "../../lib/marketPulse";
import { compareSortValues } from "../../lib/sorting";
import {
  createDebouncedSearchWriter,
  getLocationSearch,
  useLocationSearch,
  useNavigationCount,
  watchLinkClicks,
} from "../../lib/locationSearch";
import { readEnteredValues } from "../../lib/prerenderedControls";
import {
  filterProducts,
  getAvailableGenerations,
} from "../ProductPrices/utils/filtering";
import type { Product, VolumeMetricsSummary } from "../ProductPrices/types";
import { EarlyClickRecorder, replayEarlyClicks, useHydrated } from "../EarlyClicks";
import HideUnfilteredResults from "../HideUnfilteredResults";
import LocationSearchSignal from "../LocationSearchSignal";
import NoResults from "../NoResults";
import ResultCount from "../ResultCount";
import StickyHeaderTable from "../StickyHeaderTable";
import { DAY_MS, createMarketRowsBuilder, getReleaseMs } from "./buildRows";
import {
  KEY_COLUMNS,
  MARKET_COLUMNS,
  RETURN_1M_COLUMN,
  SORTABLE_COLUMNS,
  columnById,
} from "./columns";
import MarketTableRow, { MARKET_CHART_RANGE, chartHeightKey } from "./MarketTableRow";
import { getOpenCharts, setChartOpen } from "./openCharts";
import {
  AGE_FILTER_OPTIONS,
  MARKET_NO_FILTERS,
  MARKET_URL_KEYS,
  parseMarketQuery,
  serializeMarketState,
  type MarketUrlState,
} from "./urlState";

// As on /prices: one history write per typed word, and a copied link is current.
const URL_WRITE_DEBOUNCE_MS = 250;

interface MarketViewProps {
  initialProducts?: Product[];
  /** Server-rendered volume metrics (see getCachedVolumeMetrics). */
  initialVolumeMetrics?: Record<number, VolumeMetricsSummary> | null;
}

// Module-level so the "no server data" default keeps a stable identity across
// renders instead of handing useProductData a fresh array every time.
const EMPTY_PRODUCTS: Product[] = [];

export default function MarketView({
  initialProducts = EMPTY_PRODUCTS,
  initialVolumeMetrics,
}: MarketViewProps) {
  const {
    products,
    priceHistory,
    loading,
    historyLoadingStore,
    ensureHistoryLoaded,
  } = useProductData({ initialProducts });
  const { currency, convertPrice, formatPrice } = useCurrency();
  // Session-cached, referentially stable Record keyed by product_id.
  const { volumeMetrics, volumeFailure } = useVolumeMetrics(initialVolumeMetrics);

  // The visitor's choices live in the query string, the way ProductPrices
  // (/prices) keeps its own; the comments there explain each step. "" on the
  // server and during hydration, so the prerendered table is the default one.
  const locationSearch = useLocationSearch();
  const navigationCount = useNavigationCount();
  const hydrated = useHydrated();
  const [urlState, setUrlState] = useState(() => parseMarketQuery(locationSearch));
  const { gen: selectedGeneration, age: ageFilter, q: searchTerm, sort: sortId, dir: sortDirection } = urlState;
  const showAllColumns = urlState.cols === "all";
  // Whether the search text comes from the keyboard rather than from the URL.
  const [typing, setTyping] = useState(false);

  // URL -> state: the first render after hydration, a link to this page, Back.
  const [appliedUrl, setAppliedUrl] = useState({ search: locationSearch, navigationCount });
  if (appliedUrl.search !== locationSearch || appliedUrl.navigationCount !== navigationCount) {
    setAppliedUrl({ search: locationSearch, navigationCount });
    const fromUrl = parseMarketQuery(locationSearch);
    if (serializeMarketState(fromUrl) !== serializeMarketState(urlState)) {
      setUrlState(fromUrl);
      setTyping(false);
    }
  }

  // State -> URL, for changes by the visitor only.
  const [urlWriter] = useState(() =>
    createDebouncedSearchWriter(MARKET_URL_KEYS, URL_WRITE_DEBOUNCE_MS)
  );
  useEffect(() => urlWriter.cancel, [urlWriter]);
  useEffect(() => watchLinkClicks(urlWriter), [urlWriter]);

  const updateUrlState = (patch: Partial<MarketUrlState>) => {
    const next = { ...urlState, ...patch };
    setUrlState(next);
    if (patch.q !== undefined) setTyping(true);
    urlWriter.schedule(serializeMarketState(next));
  };

  // Before the first paint after hydration: apply the URL and keep what the
  // visitor entered or clicked while React was not running yet.
  const rootRef = useRef<HTMLDivElement>(null);
  const resultsRef = useRef<HTMLDivElement>(null);
  const [, renderAgain] = useReducer((count: number) => count + 1, 0);
  const finishHydration = useEffectEvent(() => {
    if (hydrated || !rootRef.current) return;
    renderAgain();
    const entered = readEnteredValues<"gen" | "age" | "q" | "sort">(rootRef.current, urlState);
    if (Object.keys(entered).length > 0) {
      const search = getLocationSearch();
      setAppliedUrl({ search, navigationCount });
      const fromUrl = parseMarketQuery(search);
      updateUrlState({
        ...fromUrl,
        ...entered,
        // On Back and on a reload the browser may have put the URL's own column
        // back into the list. That is no new choice: the direction stays.
        ...(entered.sort &&
          entered.sort !== fromUrl.sort && { dir: columnById(entered.sort).sort!.first }),
      });
      setTyping(false);
    }
    replayEarlyClicks(rootRef.current);
  });
  useLayoutEffect(() => finishHydration(), []);
  // Then show the table again where hideUnfilteredResults hid it.
  useLayoutEffect(() => {
    const results = resultsRef.current;
    if (!hydrated || !results?.hasAttribute("data-url-pending")) return;
    // Lays out the rows while the page is still long. Safari's engine would
    // otherwise first make it short without them, and lose the visitor's place.
    results.setAttribute("data-url-pending", "shown");
    results.getBoundingClientRect();
    results.removeAttribute("data-url-pending");
  }, [hydrated]);

  // The search field renders `searchTerm`, which updates at discrete priority,
  // so every keystroke paints immediately and no characters are dropped.
  // Filtering + sorting + rendering ~300 rows keys off the deferred copy and
  // therefore runs at transition priority, where React can interrupt it for
  // the next keystroke. useDeferredValue (rather than an explicit
  // startTransition pair) is the right fit here because there is exactly one
  // source of truth to defer and no imperative event to wrap.
  const deferredSearchTerm = useDeferredValue(searchTerm);
  const filterTerm = typing ? deferredSearchTerm : searchTerm;
  const isSearchPending = filterTerm !== searchTerm;
  // Any number of charts can be open. Closing one because another is opened
  // would move the row that was just pressed, often out of sight.
  const [expandedIds, setExpandedIds] = useState(getOpenCharts);
  // Back from a product: they take the height they had at once, so the scroll
  // position the browser restores shows the same rows (as on /prices).
  const [chartHeights] = useState(getCardHeights);
  useLayoutEffect(() => {
    const root = rootRef.current;
    return () => {
      if (root) rememberCardHeights(root);
    };
  }, []);

  const columns = showAllColumns ? MARKET_COLUMNS : KEY_COLUMNS;
  const sortColumn = columnById(sortId);
  const sortFieldId = useId();
  // Row objects stay the same while their product's data does, for
  // memo(MarketTableRow).
  const [buildRows] = useState(createMarketRowsBuilder);

  const ageFilterMinDays = useMemo(() => {
    return (
      AGE_FILTER_OPTIONS.find((option) => option.value === ageFilter)?.minDays ?? 0
    );
  }, [ageFilter]);

  const availableGenerations = useMemo(
    () => getAvailableGenerations(products),
    [products]
  );

  const filteredProducts = useMemo(() => {
    const baseFiltered = filterProducts(products, {
      selectedGeneration,
      selectedProductType: "all",
      searchTerm: filterTerm,
    });

    if (ageFilterMinDays === 0) {
      return baseFiltered;
    }

    const todayUtcMs = utcMidnightMs();

    return baseFiltered.filter((product) => {
      const releaseMs = getReleaseMs(product.sets?.release_date ?? null);
      if (releaseMs === null) return false;

      const daysSinceRelease = Math.max(
        0,
        Math.floor((todayUtcMs - releaseMs) / DAY_MS)
      );
      return daysSinceRelease >= ageFilterMinDays;
    });
  }, [products, selectedGeneration, filterTerm, ageFilterMinDays]);

  const rows = useMemo(
    () =>
      buildRows(
        filteredProducts,
        priceHistory,
        volumeMetrics,
        convertPrice,
        utcMidnightMs()
      ),
    [buildRows, filteredProducts, priceHistory, convertPrice, volumeMetrics]
  );

  const sortedRows = useMemo(() => {
    const valueOf = sortColumn.sort!.value;
    // compareSortValues resolves missing ("--") values BEFORE applying the
    // direction flip, so they always sink to the bottom of the table.
    return [...rows].sort((rowA, rowB) =>
      compareSortValues(valueOf(rowA), valueOf(rowB), sortDirection)
    );
  }, [rows, sortColumn, sortDirection]);

  const loadHistory = useCallback(
    (productId: number) => void ensureHistoryLoaded(productId, MARKET_CHART_RANGE),
    [ensureHistoryLoaded]
  );

  const toggleExpanded = useCallback(
    (productId: number, open: boolean) => setExpandedIds(setChartOpen(productId, open)),
    []
  );

  const sortBy = (id: string) => updateUrlState({ sort: id, dir: columnById(id).sort!.first });
  const flipSort = () => updateUrlState({ dir: sortDirection === "asc" ? "desc" : "asc" });

  // The ~300 table rows are the expensive part of this component. Building them
  // inside a useMemo means the *urgent* keystroke render (which only changes
  // `searchTerm`, not `deferredSearchTerm`) reuses the exact same element
  // objects, so React bails out of reconciling the whole body and the field
  // stays responsive. Without this, useDeferredValue would just make React
  // render all the rows twice.
  const tableBody = useMemo(
    () => (
      <tbody>
        {sortedRows.map((row, index) => (
          <MarketTableRow
            key={row.product.id}
            row={row}
            rank={index + 1}
            columns={columns}
            phoneColumn={sortColumn.phoneLabel ? sortColumn : RETURN_1M_COLUMN}
            isExpanded={expandedIds.has(row.product.id)}
            historyLoadingStore={historyLoadingStore}
            onToggle={toggleExpanded}
            onLoadHistory={loadHistory}
            knownChartHeight={chartHeights.get(chartHeightKey(row.product.id))}
            currency={currency}
            formatPrice={formatPrice}
          />
        ))}
      </tbody>
    ),
    [
      sortedRows,
      expandedIds,
      columns,
      sortColumn,
      historyLoadingStore,
      currency,
      formatPrice,
      toggleExpanded,
      loadHistory,
      chartHeights,
    ]
  );

  // Zero results (F093): replace the header-only table with a reset panel.
  const showNoResults = !loading && products.length > 0 && rows.length === 0;

  return (
    <div ref={rootRef} className="min-h-screen bg-[var(--pf-bg)] md:p-6 print:px-0">
      <EarlyClickRecorder />
      {/* In its own boundary: it must not keep the table out of the static HTML. */}
      <Suspense fallback={null}>
        <LocationSearchSignal />
      </Suspense>
      <div className="space-y-4 md:space-y-6">
        <ControlBar
          selectedGeneration={selectedGeneration}
          availableGenerations={availableGenerations}
          onGenerationChange={(gen) => updateUrlState({ gen })}
          searchTerm={searchTerm}
          onSearchChange={(q) => updateUrlState({ q })}
          selectedAgeFilter={ageFilter}
          ageFilterOptions={AGE_FILTER_OPTIONS.map((option) => ({
            label: option.label,
            value: option.value,
          }))}
          onAgeFilterChange={(age) => updateUrlState({ age })}
          chartTimeframe={MARKET_CHART_RANGE}
          onChartTimeframeChange={() => {}}
          showChartTimeframe={false}
          showProductTypeFilter={false}
        />

        <div ref={resultsRef} suppressHydrationWarning className="space-y-4 md:space-y-6">
          {!hydrated && (
            <HideUnfilteredResults urlKeys={MARKET_URL_KEYS} />
          )}

          {ageFilter !== "all" && (
            <div className="text-xs text-slate-500 -mt-3">
              Products without a valid release date are excluded when a minimum
              age filter is active.
            </div>
          )}

          {/* The count and the table both read from the deferred search term, so
              they always agree; aria-busy is the only signal that a transition is
              still in flight (no visual flicker mid-transition). */}
          <div
            className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between text-sm text-slate-600"
            aria-busy={isSearchPending}
          >
            <div>
              <ResultCount count={rows.length} />
              <p className="text-xs text-slate-500">
                <ReturnsCurrencyNote />
              </p>
            </div>
            {/* On a phone the column headers are gone, so this does their job. */}
            <div className="flex items-center gap-2 md:hidden">
              <label htmlFor={sortFieldId} className="shrink-0 font-semibold text-slate-700">
                Sort by
              </label>
              <select
                id={sortFieldId}
                data-url-key="sort"
                value={sortId}
                // Never flipSort: a choice made while the page loads arrives
                // here after finishHydration has already applied it.
                onChange={(event) => sortBy(event.target.value)}
                className="min-h-11 min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-3 text-base text-slate-900"
              >
                {SORTABLE_COLUMNS.map((column) => (
                  <option key={column.id} value={column.id}>
                    {column.label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={flipSort}
                aria-label={sortDirection === "asc" ? "Lowest first" : "Highest first"}
                className="min-h-11 min-w-11 rounded-lg border border-slate-300 bg-white text-slate-700"
              >
                {sortDirection === "asc" ? "▲" : "▼"}
              </button>
            </div>
            <div className="hidden items-center gap-3 md:flex print:hidden">
              <button
                type="button"
                onClick={() => updateUrlState({ cols: showAllColumns ? "key" : "all" })}
                className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 shadow-sm hover:bg-slate-50"
              >
                {showAllColumns ? "Show key columns" : "Show all columns"}
              </button>
              <div className="text-xs text-slate-500">
                Click a column header to sort.
              </div>
            </div>
          </div>

          <SalesFiguresNotice failure={volumeFailure} />

          {loading && <div className="text-slate-600">Loading products…</div>}

          {showNoResults && (
            <NoResults
              query={filterTerm.trim()}
              onClearFilters={() => updateUrlState(MARKET_NO_FILTERS)}
            />
          )}

          {!loading && !showNoResults && (
            <div className="rounded-xl border border-slate-200 bg-white shadow-sm">
              <StickyHeaderTable className="@container rounded-xl">
                <table
                  className={`${showAllColumns ? "md:min-w-[1440px] [--print-text:1.1cqw] print:[&_a>span[aria-hidden]]:hidden" : "lg:min-w-[900px]"} w-full table-fixed text-sm md:table-auto`}
                >
                  <thead className="hidden bg-slate-50 text-xs uppercase tracking-wide text-slate-500 md:table-header-group print:table-header-group">
                    {/* Of the headers clicked early, only the last one counts. */}
                    <tr data-click-group>
                      <th className="sticky left-0 z-20 w-14 min-w-14 bg-slate-50 px-3 py-3 text-left">#</th>
                      {columns.map((column) => (
                        <th
                          key={column.id}
                          className={`bg-slate-50 px-3 py-3 ${column.align === "right" ? "text-right" : "text-left"} ${
                            column.id === "product" ? "sticky left-14 z-20" : ""
                          } ${column.headerClassName ?? ""}`}
                          aria-sort={
                            !column.sort
                              ? undefined
                              : sortId !== column.id
                                ? "none"
                                : sortDirection === "asc"
                                  ? "ascending"
                                  : "descending"
                          }
                        >
                          {column.sort ? (
                            <button
                              type="button"
                              onClick={() => (sortId === column.id ? flipSort() : sortBy(column.id))}
                              title={column.title}
                              className="font-semibold uppercase tracking-wide text-slate-500 hover:text-slate-700 print:contents"
                            >
                              {column.label}
                              {sortId === column.id && (
                                <span aria-hidden="true">{sortDirection === "asc" ? " ▲" : " ▼"}</span>
                              )}
                            </button>
                          ) : (
                            column.label
                          )}
                        </th>
                      ))}
                      <th className="px-3 py-3 text-right print:hidden">Chart</th>
                    </tr>
                  </thead>
                  {tableBody}
                </table>
              </StickyHeaderTable>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
