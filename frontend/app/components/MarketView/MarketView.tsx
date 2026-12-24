"use client";

import { useCallback, useDeferredValue, useId, useMemo, useState } from "react";
import ControlBar from "../ProductPrices/controls/ControlBar";
import { useProductData } from "../ProductPrices/hooks/useProductData";
import { useCurrency } from "../../context/CurrencyContext";
import { useVolumeMetrics } from "../ProductPrices/hooks/useVolumeMetrics";
import { utcMidnightMs } from "../../lib/marketPulse";
import { compareSortValues, type SortDirection } from "../../lib/sorting";
import {
  filterProducts,
  getAvailableGenerations,
} from "../ProductPrices/utils/filtering";
import type { Product, VolumeMetricsSummary } from "../ProductPrices/types";
import NoResults from "../NoResults";
import StickyHeaderTable from "../StickyHeaderTable";
import { DAY_MS, createMarketRowsBuilder, getReleaseMs } from "./buildRows";
import {
  KEY_COLUMNS,
  MARKET_COLUMNS,
  RETURN_1M_COLUMN,
  SORTABLE_COLUMNS,
  columnById,
} from "./columns";
import MarketTableRow, { MARKET_CHART_RANGE } from "./MarketTableRow";

const AGE_FILTER_OPTIONS = [
  { label: "All Ages", value: "all", minDays: 0 },
  { label: "1 Month+", value: "1m", minDays: 30 },
  { label: "3 Months+", value: "3m", minDays: 90 },
  { label: "6 Months+", value: "6m", minDays: 180 },
  { label: "1 Year+", value: "1y", minDays: 365 },
] as const;

type AgeFilterValue = (typeof AGE_FILTER_OPTIONS)[number]["value"];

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
  const volumeMetrics = useVolumeMetrics(initialVolumeMetrics);

  const [selectedGeneration, setSelectedGeneration] = useState("all");
  const [searchTerm, setSearchTerm] = useState("");
  // The search field renders `searchTerm`, which updates at discrete priority,
  // so every keystroke paints immediately and no characters are dropped.
  // Filtering + sorting + rendering ~300 rows keys off the deferred copy and
  // therefore runs at transition priority, where React can interrupt it for
  // the next keystroke. useDeferredValue (rather than an explicit
  // startTransition pair) is the right fit here because there is exactly one
  // source of truth to defer and no imperative event to wrap.
  const deferredSearchTerm = useDeferredValue(searchTerm);
  const isSearchPending = deferredSearchTerm !== searchTerm;
  const [ageFilter, setAgeFilter] = useState<AgeFilterValue>("all");
  const [sortId, setSortId] = useState("release_date");
  const [sortDirection, setSortDirection] = useState<SortDirection>("desc");
  const [expandedProductId, setExpandedProductId] = useState<number | null>(
    null
  );
  const [showAllColumns, setShowAllColumns] = useState(false);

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
      searchTerm: deferredSearchTerm,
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
  }, [products, selectedGeneration, deferredSearchTerm, ageFilterMinDays]);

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
    (productId: number, open: boolean) => {
      setExpandedProductId(open ? productId : null);
      if (open) loadHistory(productId);
    },
    [loadHistory]
  );

  const sortBy = (id: string) => {
    if (sortId === id) {
      setSortDirection((prev) => (prev === "asc" ? "desc" : "asc"));
      return;
    }
    setSortId(id);
    setSortDirection(columnById(id).sort!.first);
  };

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
            isExpanded={expandedProductId === row.product.id}
            historyLoadingStore={historyLoadingStore}
            onToggle={toggleExpanded}
            onRetry={loadHistory}
            currency={currency}
            formatPrice={formatPrice}
          />
        ))}
      </tbody>
    ),
    [
      sortedRows,
      expandedProductId,
      columns,
      sortColumn,
      historyLoadingStore,
      currency,
      formatPrice,
      toggleExpanded,
      loadHistory,
    ]
  );

  // Zero results (F093): replace the header-only table with a reset panel.
  const showNoResults = !loading && products.length > 0 && rows.length === 0;

  return (
    <div className="min-h-screen bg-[var(--pf-bg)] md:p-6">
      <div className="space-y-4 md:space-y-6">
        <ControlBar
          selectedGeneration={selectedGeneration}
          availableGenerations={availableGenerations}
          onGenerationChange={setSelectedGeneration}
          searchTerm={searchTerm}
          onSearchChange={setSearchTerm}
          selectedAgeFilter={ageFilter}
          ageFilterOptions={AGE_FILTER_OPTIONS.map((option) => ({
            label: option.label,
            value: option.value,
          }))}
          onAgeFilterChange={(value) => setAgeFilter(value as AgeFilterValue)}
          chartTimeframe={MARKET_CHART_RANGE}
          onChartTimeframeChange={() => {}}
          showChartTimeframe={false}
          showProductTypeFilter={false}
        />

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
            Found {rows.length} {rows.length === 1 ? "product" : "products"}
          </div>
          {/* On a phone the column headers are gone, so this does their job. */}
          <div className="flex items-center gap-2 md:hidden">
            <label htmlFor={sortFieldId} className="shrink-0 font-semibold text-slate-700">
              Sort by
            </label>
            <select
              id={sortFieldId}
              value={sortId}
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
              onClick={() => sortBy(sortId)}
              aria-label={sortDirection === "asc" ? "Lowest first" : "Highest first"}
              className="min-h-11 min-w-11 rounded-lg border border-slate-300 bg-white text-slate-700"
            >
              {sortDirection === "asc" ? "▲" : "▼"}
            </button>
          </div>
          <div className="hidden items-center gap-3 md:flex">
            <button
              type="button"
              onClick={() => setShowAllColumns((prev) => !prev)}
              className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 shadow-sm hover:bg-slate-50"
              aria-pressed={showAllColumns}
            >
              {showAllColumns ? "Show key columns" : "Show all columns"}
            </button>
            <div className="text-xs text-slate-500">
              Click a column header to sort.
            </div>
          </div>
        </div>

        {loading && <div className="text-slate-600">Loading products…</div>}

        {showNoResults && (
          <NoResults
            query={deferredSearchTerm.trim()}
            onClearFilters={() => {
              setSelectedGeneration("all");
              setSearchTerm("");
              setAgeFilter("all");
            }}
          />
        )}

        {!loading && !showNoResults && (
          <div className="rounded-xl border border-slate-200 bg-white shadow-sm">
            <StickyHeaderTable className="@container rounded-xl">
              <table className={`${showAllColumns ? "md:min-w-[1440px]" : "lg:min-w-[900px]"} w-full table-fixed text-sm md:table-auto`}>
                <thead className="hidden bg-slate-50 text-xs uppercase tracking-wide text-slate-500 md:table-header-group">
                  <tr>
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
                            onClick={() => sortBy(column.id)}
                            title={column.title}
                            className="font-semibold uppercase tracking-wide text-slate-500 hover:text-slate-700"
                          >
                            {column.label}
                            {sortId === column.id && (
                              <span aria-hidden="true"> {sortDirection === "asc" ? "▲" : "▼"}</span>
                            )}
                          </button>
                        ) : (
                          column.label
                        )}
                      </th>
                    ))}
                    <th className="px-3 py-3 text-right">Chart</th>
                  </tr>
                </thead>
                {tableBody}
              </table>
            </StickyHeaderTable>
          </div>
        )}
      </div>
    </div>
  );
}
