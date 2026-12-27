"use client";

import { memo, useEffect, useSyncExternalStore, type ReactNode } from "react";
import { hasCurrentPrice } from "../../lib/priceGuard";
import {
  useHasHistoryFailed,
  useIsHistoryLoading,
  useIsReloadNeeded,
  type HistoryLoadingStore,
} from "../ProductPrices/hooks/historyLoadingStore";
import LazyChart from "../charts/LazyChart";
import type { MarketRow } from "./buildRows";
import type { MarketColumn, MarketMoney } from "./columns";
import { productTypeName } from "./MarketProductCell";

/** The range of the chart in an opened row. */
export const MARKET_CHART_RANGE = "1Y";

/** For cardHeights.ts. */
export const chartHeightKey = (productId: number) => `market-chart:${productId}`;

interface MarketTableRowProps extends MarketMoney {
  row: MarketRow;
  /** 1-based position in the current sort order. */
  rank: number;
  /** KEY_COLUMNS or MARKET_COLUMNS (stable identities). */
  columns: readonly MarketColumn[];
  /** The figure under the price on a phone. */
  phoneColumn: MarketColumn;
  isExpanded: boolean;
  historyLoadingStore: HistoryLoadingStore;
  /** Both must be referentially stable or every row re-renders. */
  onToggle: (productId: number, open: boolean) => void;
  onLoadHistory: (productId: number) => void;
  /** Of the opened chart, when the visitor was here before. */
  knownChartHeight?: number;
}

/**
 * One product's table row, plus its chart row when open.
 *
 * memo(): every prop is a primitive or a stable reference, and the row object
 * comes from createMarketRowsBuilder, so opening, closing or loading one
 * product renders that product's row only (F125). The loading and failure
 * flags are read here, per product, for the same reason.
 */
function MarketTableRow({
  row,
  rank,
  columns,
  phoneColumn,
  isExpanded,
  historyLoadingStore,
  onToggle,
  onLoadHistory,
  knownChartHeight,
  currency,
  formatPrice,
}: MarketTableRowProps) {
  const { product } = row;
  const money = { currency, formatPrice };

  return (
    <>
      <tr className={`group border-t border-slate-100 hover:bg-slate-50 ${isExpanded ? "print:break-after-avoid" : ""}`}>
        <td className="hidden w-14 min-w-14 bg-white px-3 py-4 text-slate-500 group-hover:bg-slate-50 md:sticky md:left-0 md:z-10 md:table-cell print:table-cell">
          {rank}
        </td>
        {columns.map((column) => {
          // The product names its row: a screen reader says it with every figure.
          const isProduct = column.id === "product";
          const Cell = isProduct ? "th" : "td";
          return (
            <Cell
              key={column.id}
              scope={isProduct ? "row" : undefined}
              className={`py-3 group-hover:bg-slate-50 md:py-4 ${
                isProduct ? "pl-2 pr-1 text-left font-normal md:z-10 md:px-3" : column.id === "set" ? "hidden px-3" : "hidden px-3 md:table-cell print:table-cell"
              } ${column.align === "right" ? "text-right text-slate-600" : ""} ${column.className ?? ""}`}
            >
              {column.render(row, money)}
            </Cell>
          );
        })}
        {/* These two set the column widths of the phone's fixed table, so that
            the longest price and name still fit at 320 px. */}
        <td className="w-[6.25rem] px-1 py-3 text-right md:hidden print:hidden">
          <div translate="no" className="text-sm font-semibold tabular-nums text-slate-900">
            {formatPrice(product.usd_price)}
          </div>
          <div className="mt-0.5 text-xs text-slate-500">
            <span>{phoneColumn.phoneLabel}</span> <span>{phoneColumn.render(row, money)}</span>
          </div>
        </td>
        <td className="w-16 py-3 pl-1 pr-2 text-right md:w-auto md:px-3 md:py-4 print:hidden">
          <button
            type="button"
            onClick={() => onToggle(product.id, !isExpanded)}
            aria-label={`${isExpanded ? "Hide" : "Show"} price chart: ${product.sets?.name ?? ""} ${productTypeName(product)}${
              product.variant ? `, ${product.variant}` : ""
            }`}
            aria-expanded={isExpanded}
            className="min-h-11 min-w-13 rounded-md border border-slate-200 px-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 md:min-h-0 md:px-3 md:py-1"
          >
            {isExpanded ? "Hide" : "Show"}
          </button>
        </td>
      </tr>
      {isExpanded && (
        <ChartRow
          columnCount={columns.length}
          heightKey={chartHeightKey(product.id)}
          minHeight={row.history === undefined ? knownChartHeight : undefined}
        >
          <MarketRowChart row={row} historyLoadingStore={historyLoadingStore} onLoadHistory={onLoadHistory} />
        </ChartRow>
      )}
    </>
  );
}

// Tailwind's md, where the table turns from three columns into all of them. Paper
// has them all, too.
const WIDE_TABLE = "(min-width: 48rem), print";
const subscribeToWidth = (listener: () => void) => {
  const query = window.matchMedia(WIDE_TABLE);
  query.addEventListener("change", listener);
  return () => query.removeEventListener("change", listener);
};

/**
 * The row below an opened one. It may only span the columns that are visible: a
 * phone's table is a fixed layout, where every further column would take its
 * share of the product names' width.
 */
function ChartRow({ columnCount, heightKey, minHeight, children }: {
  columnCount: number;
  heightKey: string;
  /** While the chart is not there yet. */
  minHeight?: number;
  children: ReactNode;
}) {
  const isWide = useSyncExternalStore(
    subscribeToWidth,
    () => window.matchMedia(WIDE_TABLE).matches,
    () => true
  );
  return (
    <tr className="bg-slate-50">
      {/* # and Chart, or a phone's product, price and Chart. */}
      <td colSpan={isWide ? columnCount + 2 : 3} className="p-0">
        {/* As wide as the visible part of the table (its @container), and
            kept there while the columns scroll sideways. */}
        <div
          data-height-key={heightKey}
          style={{ minHeight }}
          className="sticky left-0 w-[100cqw] px-3 py-4 md:px-6 md:py-5 print:w-0 print:min-w-full"
        >
          {children}
        </div>
      </td>
    </tr>
  );
}

function Notice({ children }: { children: ReactNode }) {
  return (
    <div className="rounded-lg border border-dashed border-slate-300 bg-white p-4 text-sm text-slate-600">{children}</div>
  );
}

// The plot of 220 px and what is above it: the height of what is in the place
// of the chart until it is there, so that the rows below move only once. A
// product without a yearly return names the days its figures are from, which
// takes two more lines on a phone, unless its price is withheld: then it has no
// return at all.
const CHART_HEIGHT = "h-[277px]";
const YOUNG_CHART_HEIGHT = "h-[345px] sm:h-[277px]";

function MarketRowChart({
  row: { product, history, maxDrawdown },
  historyLoadingStore,
  onLoadHistory,
}: Pick<MarketTableRowProps, "row" | "historyLoadingStore" | "onLoadHistory">) {
  const loading = useIsHistoryLoading(historyLoadingStore, product.id);
  const failed = useHasHistoryFailed(historyLoadingStore, product.id);
  const reloadNeeded = useIsReloadNeeded(historyLoadingStore, product.id);
  // Also for a chart that is still open from the last visit to the page.
  useEffect(() => onLoadHistory(product.id), [onLoadHistory, product.id]);

  if (history === undefined && failed) {
    return (
      <Notice>
        <span role="alert">
          {reloadNeeded ? "The price history still could not be loaded." : "Could not load the price history."}
        </span>{" "}
        <button
          type="button"
          onClick={() => (reloadNeeded ? window.location.reload() : onLoadHistory(product.id))}
          className="font-semibold text-[var(--pf-pokeblue)] underline"
        >
          {reloadNeeded ? "Reload the page" : "Try again"}
        </button>
      </Notice>
    );
  }
  const isLoading = loading || history === undefined;
  // Never priced: a chart's box would shrink to the line below again.
  if (isLoading && product.price_recorded_at === null) return <Notice>Loading price history…</Notice>;
  if (!isLoading && history.length < 2) return <Notice>There is no price history for this product yet.</Notice>;

  const isYoung = hasCurrentPrice(product) && typeof product.returns?.[MARKET_CHART_RANGE] !== "number";
  const chartHeight = isYoung ? YOUNG_CHART_HEIGHT : CHART_HEIGHT;
  return (
    <div className="rounded-lg border border-slate-200 bg-white p-3 md:p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <div className="text-sm font-semibold text-slate-800">
          Price history <span className="font-normal text-slate-500">({MARKET_CHART_RANGE})</span>
        </div>
        {product.url && (
          <a
            href={product.url}
            target="_blank"
            rel="noopener noreferrer"
            className="text-xs font-semibold text-[var(--pf-pokeblue)] hover:underline"
          >
            View on TCGplayer →
          </a>
        )}
      </div>
      <div className="mt-3">
        {isLoading ? (
          <div
            className={`${chartHeight} flex items-center justify-center rounded-md border border-slate-200 bg-slate-100 text-sm text-slate-600`}
          >
            Loading price history…
          </div>
        ) : (
          <LazyChart heightClassName={chartHeight}>
            {({ PriceChart }) => (
              <PriceChart
                data={history}
                range={MARKET_CHART_RANGE}
                height={220}
                releaseDate={product.sets?.release_date}
                returns={product.returns}
                maxDrawdown1Y={maxDrawdown}
                priceWithheld={!hasCurrentPrice(product)}
              />
            )}
          </LazyChart>
        )}
      </div>
    </div>
  );
}

export default memo(MarketTableRow);
