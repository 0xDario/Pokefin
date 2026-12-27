import type { ReactNode } from "react";
import SignedPercent from "../SignedPercent";
import { formatDateOnly, formatInteger, formatMoney } from "../../lib/format";
import type { SortDirection, SortValue } from "../../lib/sorting";
import type { CurrencyContextValue } from "../../context/CurrencyContext";
import type { MarketRow, ReturnWindowLabel } from "./buildRows";
import MiniSparkline from "./MiniSparkline";
import MarketProductCell, { productTypeName } from "./MarketProductCell";

/** The currency and its formatter, for the cells that show money. */
export type MarketMoney = Pick<CurrencyContextValue, "currency" | "formatPrice">;

/**
 * One column of the Market table: header, cell and sort in one place. On a
 * phone the table shows only the product, its price and one figure, so there
 * the columns are the choices of the "Sort by" list instead.
 */
export interface MarketColumn {
  id: string;
  label: string;
  /** Hover text of the header. */
  title?: string;
  align: "left" | "right";
  /** Shown before "Show all columns" is pressed. */
  isKey?: boolean;
  /** Extra classes for the body cells, and for the header cell. */
  className?: string;
  headerClassName?: string;
  render: (row: MarketRow, money: MarketMoney) => ReactNode;
  /** Omitted for a column that cannot be sorted. */
  sort?: { value: (row: MarketRow) => SortValue; first: SortDirection };
  /**
   * What the figure is called in a phone row, while the table is sorted by
   * it. Without one the row shows the 1M return: product, set and price are in
   * every row, and the release date is left to the "Sort by" list.
   */
  phoneLabel?: string;
}

const MISSING = <span className="text-slate-500">--</span>;

function returnColumn(label: ReturnWindowLabel, isKey = false): MarketColumn {
  return {
    id: `return_${label.toLowerCase()}`,
    label,
    title: `Price change over ${label}`,
    align: "right",
    isKey,
    render: (row) => <SignedPercent value={row.returns[label]} />,
    sort: { value: (row) => row.returns[label], first: "desc" },
    phoneLabel: label,
  };
}

export const RETURN_1M_COLUMN = returnColumn("1M", true);

export const MARKET_COLUMNS: readonly MarketColumn[] = [
  {
    id: "product",
    label: "Product",
    align: "left",
    isKey: true,
    // Frozen beside the # column, which is 3.5rem wide.
    className: "md:sticky md:left-14 bg-white",
    render: (row) => <MarketProductCell product={row.product} />,
    sort: {
      value: ({ product }) => `${productTypeName(product)} ${product.variant || ""}`.trim().toLowerCase(),
      first: "asc",
    },
  },
  {
    id: "set",
    label: "Set",
    align: "left",
    isKey: true,
    // The product cell names the set as well. A tablet needs the room for the price.
    className: "md:hidden lg:table-cell print:table-cell",
    headerClassName: "md:hidden lg:table-cell print:table-cell",
    render: ({ product: { sets } }) => (
      <div className="space-y-1">
        <div className="text-sm font-medium text-slate-800">{sets?.name || "Unknown Set"}</div>
        <div className="text-xs text-slate-500">
          {`${sets?.generations?.name || "Unknown"} / ${sets?.code || "N/A"}${
            sets?.era_number ? ` / ${sets.era_number}` : ""
          }`}
        </div>
      </div>
    ),
    sort: { value: (row) => (row.product.sets?.name || "Unknown Set").toLowerCase(), first: "asc" },
  },
  {
    id: "price",
    label: "Price",
    align: "right",
    isKey: true,
    // Wide enough for "US$1,234.56": the column keeps its width when the
    // shared CAD page switches to USD.
    render: (row, { formatPrice }) => (
      <span translate="no" className="inline-block min-w-[5.5rem] print:min-w-0 font-semibold tabular-nums text-slate-900">
        {formatPrice(row.product.usd_price)}
      </span>
    ),
    sort: { value: (row) => row.price, first: "desc" },
  },
  {
    id: "release_date",
    label: "Release",
    align: "right",
    className: "whitespace-nowrap",
    render: (row) => formatDateOnly(row.product.sets?.release_date),
    sort: { value: (row) => row.releaseMs, first: "desc" },
  },
  {
    id: "days_since_release",
    label: "Days Since",
    title: "Days since release",
    align: "right",
    render: (row) => row.daysSinceRelease ?? MISSING,
    sort: { value: (row) => row.daysSinceRelease, first: "asc" },
    phoneLabel: "Days out",
  },
  {
    id: "price_per_day",
    label: "Price/Day",
    title: "Price divided by days since release",
    align: "right",
    render: (row, { currency }) => <span translate="no">{formatMoney(row.pricePerDay, currency)}</span>,
    sort: { value: (row) => row.pricePerDay, first: "desc" },
    phoneLabel: "Per day",
  },
  {
    id: "cagr",
    label: "CAGR",
    title: "Compound yearly growth since the first recorded price. Blank until there is a year of prices.",
    align: "right",
    render: (row) => <SignedPercent value={row.cagr} />,
    sort: { value: (row) => row.cagr, first: "desc" },
    phoneLabel: "CAGR",
  },
  {
    id: "max_drawdown",
    label: "Max DD 1Y",
    title: "Largest fall from a peak to a later low over the last year",
    align: "right",
    render: (row) => <SignedPercent value={row.maxDrawdown === null ? null : -row.maxDrawdown} />,
    // Sorted by the figure it shows, so the smallest fall is the highest.
    sort: { value: (row) => (row.maxDrawdown === null ? null : -row.maxDrawdown), first: "desc" },
    phoneLabel: "Max DD 1Y",
  },
  {
    id: "volatility_30d",
    label: "Volatility 30D (ann.)",
    title:
      "Annualised volatility: standard deviation of daily price changes over the last 30 priced days, times the square root of 365. Set Analytics shows the daily figure, about 19 times smaller for the same price swings.",
    align: "right",
    // A size, not a gain or a loss: no sign and no gain or loss colour.
    render: (row) =>
      row.volatility30d === null ? (
        MISSING
      ) : (
        <span translate="no" className="font-semibold tabular-nums text-slate-700">
          {`${row.volatility30d.toFixed(2)}%`}
        </span>
      ),
    sort: { value: (row) => row.volatility30d, first: "asc" },
    phoneLabel: "Volatility",
  },
  returnColumn("7D", true),
  RETURN_1M_COLUMN,
  returnColumn("3M", true),
  returnColumn("6M"),
  returnColumn("1Y"),
  {
    id: "vol_30d",
    label: "Units sold (30d)",
    title: "Units sold on TCGplayer in the last 30 complete days",
    align: "right",
    isKey: true,
    render: (row) =>
      row.unitsSold30d === null ? (
        MISSING
      ) : (
        <span className="font-semibold tabular-nums text-slate-700">{formatInteger(row.unitsSold30d)}</span>
      ),
    sort: { value: (row) => row.unitsSold30d, first: "desc" },
    phoneLabel: "Sold 30d",
  },
  {
    id: "vol_trend",
    label: "Volume trend",
    title: "Units sold in the last 30 days against the 30 days before. Blank until both periods are complete.",
    align: "right",
    isKey: true,
    render: (row) => <SignedPercent value={row.volumeTrend} />,
    sort: { value: (row) => row.volumeTrend, first: "desc" },
    phoneLabel: "Volume",
  },
  {
    id: "last_7d",
    label: "Last 7D",
    align: "right",
    // Too wide for a sheet of paper that has to hold all columns.
    className: "print:hidden!",
    headerClassName: "print:hidden!",
    render: ({ product }) =>
      (product.historyMetrics?.last7Days.length ?? 0) > 1 ? (
        <MiniSparkline prices={product.historyMetrics!.last7Days} className="ml-auto" />
      ) : (
        MISSING
      ),
  },
];

export const KEY_COLUMNS = MARKET_COLUMNS.filter((column) => column.isKey);
export const SORTABLE_COLUMNS = MARKET_COLUMNS.filter((column) => column.sort);

export function columnById(id: string): MarketColumn {
  return MARKET_COLUMNS.find((column) => column.id === id)!;
}
