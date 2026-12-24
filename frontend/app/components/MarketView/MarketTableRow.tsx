"use client";

import dynamic from "next/dynamic";
import { memo, type ReactNode } from "react";
import { hasCurrentPrice } from "../../lib/priceGuard";
import {
  useHasHistoryFailed,
  useIsHistoryLoading,
  type HistoryLoadingStore,
} from "../ProductPrices/hooks/historyLoadingStore";
import type { MarketRow } from "./buildRows";
import type { MarketColumn, MarketMoney } from "./columns";
import { productTypeName } from "./MarketProductCell";

// Must import through ChartBundle (never "../PriceChart" directly) so Recharts
// stays in the single shared async chunk instead of forking a second copy.
const PriceChart = dynamic(
  () => import("../charts/ChartBundle").then((m) => m.PriceChart),
  {
    ssr: false,
    loading: () => (
      <div className="h-[200px] w-full animate-pulse rounded-md border border-slate-200 bg-slate-100" />
    ),
  }
);

/** The range of the chart in an opened row. */
export const MARKET_CHART_RANGE = "1Y";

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
  onRetry: (productId: number) => void;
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
  onRetry,
  currency,
  formatPrice,
}: MarketTableRowProps) {
  const { product } = row;
  const money = { currency, formatPrice };

  return (
    <>
      <tr className="group border-t border-slate-100 hover:bg-slate-50">
        <td className="hidden w-14 min-w-14 bg-white px-3 py-4 text-slate-500 group-hover:bg-slate-50 md:sticky md:left-0 md:z-10 md:table-cell">
          {rank}
        </td>
        {columns.map((column) => (
          <td
            key={column.id}
            className={`py-3 group-hover:bg-slate-50 md:py-4 ${
              column.id === "product" ? "pl-2 pr-1 md:z-10 md:px-3" : column.id === "set" ? "hidden px-3" : "hidden px-3 md:table-cell"
            } ${column.align === "right" ? "text-right text-slate-600" : ""} ${column.className ?? ""}`}
          >
            {column.render(row, money)}
          </td>
        ))}
        {/* These two set the column widths of the phone's fixed table, so that
            the longest price and name still fit at 320 px. */}
        <td className="w-[6.25rem] px-1 py-3 text-right md:hidden">
          <div className="text-sm font-semibold tabular-nums text-slate-900">{formatPrice(product.usd_price)}</div>
          <div className="mt-0.5 text-xs text-slate-500">
            {phoneColumn.phoneLabel} {phoneColumn.render(row, money)}
          </div>
        </td>
        <td className="w-16 py-3 pl-1 pr-2 text-right md:w-auto md:px-3 md:py-4">
          <button
            type="button"
            onClick={() => onToggle(product.id, !isExpanded)}
            aria-label={`${isExpanded ? "Hide" : "Show"} price chart: ${product.sets?.name ?? ""} ${productTypeName(product)}${
              product.variant ? `, ${product.variant}` : ""
            }`}
            aria-expanded={isExpanded}
            className="min-h-11 min-w-12 rounded-md border border-slate-200 px-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 md:min-h-0 md:px-3 md:py-1"
          >
            {isExpanded ? "Hide" : "Show"}
          </button>
        </td>
      </tr>
      {isExpanded && (
        <tr className="bg-slate-50">
          <td colSpan={columns.length + 3} className="p-0">
            {/* As wide as the visible part of the table (its @container), and
                kept there while the columns scroll sideways. */}
            <div className="sticky left-0 w-[100cqw] px-3 py-4 md:px-6 md:py-5">
              <MarketRowChart row={row} historyLoadingStore={historyLoadingStore} onRetry={onRetry} />
            </div>
          </td>
        </tr>
      )}
    </>
  );
}

function Notice({ children }: { children: ReactNode }) {
  return (
    <div className="rounded-lg border border-dashed border-slate-300 bg-white p-4 text-sm text-slate-600">{children}</div>
  );
}

function MarketRowChart({
  row: { product, history, maxDrawdown },
  historyLoadingStore,
  onRetry,
}: Pick<MarketTableRowProps, "row" | "historyLoadingStore" | "onRetry">) {
  const loading = useIsHistoryLoading(historyLoadingStore, product.id);
  const failed = useHasHistoryFailed(historyLoadingStore, product.id);

  if (history === undefined && failed) {
    return (
      <Notice>
        <span role="alert">Could not load the price history.</span>{" "}
        <button
          type="button"
          onClick={() => onRetry(product.id)}
          className="font-semibold text-[var(--pf-pokeblue)] underline"
        >
          Try again
        </button>
      </Notice>
    );
  }
  if (loading || history === undefined) return <Notice>Loading price history…</Notice>;
  if (history.length < 2) return <Notice>There is no price history for this product yet.</Notice>;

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
        <PriceChart
          data={history}
          range={MARKET_CHART_RANGE}
          height={220}
          releaseDate={product.sets?.release_date}
          returns={product.returns}
          maxDrawdown1Y={maxDrawdown}
          priceWithheld={!hasCurrentPrice(product)}
        />
      </div>
    </div>
  );
}

export default memo(MarketTableRow);
