import { formatDateOnly, formatMoney, type CurrencyCode } from "../lib/format";
import type { SortValue } from "../lib/sorting";
import type { SortableColumn } from "../components/SortableTable/SortableTable";
import { getPriceStatus, type ComparisonRow, type PriceStatus } from "./compareMath";

// Page convention: missing values render as an em dash character.
const MISSING = "\u2014";

// Shopify prices, costs and every derived figure here are CAD; only
// marketPriceUsd is USD and passes "USD" explicitly.
export function formatCurrency(value: number | null, currency: CurrencyCode = "CAD"): string {
  return formatMoney(value, currency, { missing: MISSING });
}

export function formatSignedCurrency(value: number | null): string {
  return formatMoney(value, "CAD", { signed: true, missing: MISSING });
}

export function formatPercent(value: number | null): string {
  if (value === null || Number.isNaN(value)) return MISSING;
  return `${value.toFixed(1)}%`;
}

export type CompareSortKey =
  | "sku"
  | "title"
  | "shopifyPrice"
  | "shopifyCost"
  | "marketPriceUsd"
  | "marketPriceCad"
  | "difference"
  | "differencePct";

export type ShopifyMarginSortKey =
  | "sku"
  | "title"
  | "shopifyPrice"
  | "shopifyCost"
  | "shopifyProfit"
  | "shopifyMargin";

export type MarketMarginSortKey =
  | "sku"
  | "title"
  | "releaseDateMs"
  | "marketPriceUsd"
  | "marketPriceCad"
  | "shopifyCost"
  | "marketProfit"
  | "marketProfitPerDay"
  | "marketMargin";

type AnySortKey = CompareSortKey | ShopifyMarginSortKey | MarketMarginSortKey;
type Column<K extends AnySortKey> = SortableColumn<ComparisonRow, K>;

/** Every sort key is a number, string or null field of ComparisonRow. */
export function comparisonSortValue(row: ComparisonRow, key: AnySortKey): SortValue {
  const value = row[key];
  return typeof value === "number" || typeof value === "string" ? value : null;
}

export function comparisonRowKey(row: ComparisonRow): string {
  return row.sku;
}

// Case- and accent-insensitive, as the page always sorted titles and skus.
const TITLE_COLLATOR = new Intl.Collator(undefined, { sensitivity: "base" });
export const compareTitles = (a: string, b: string): number => TITLE_COLLATOR.compare(a, b);

const STATUS_STYLES: Record<PriceStatus, string> = {
  Below: "bg-rose-100 text-rose-700",
  Above: "bg-emerald-100 text-emerald-700",
  OK: "bg-slate-100 text-slate-700",
  "N/A": "bg-slate-100 text-slate-700",
};

// Shared column pieces. Cell classes are the ones the page used before the
// split, so the tables look the same.
function skuColumn<K extends AnySortKey>(): Column<K> {
  return {
    id: "sku",
    label: "SKU",
    sortKey: "sku" as K,
    widthClassName: "w-28",
    cellClassName: "px-3 py-3 font-medium text-slate-900 break-all",
    cell: (row) => row.sku,
  };
}

function titleColumn<K extends AnySortKey>(): Column<K> {
  return {
    id: "title",
    label: "Title",
    sortKey: "title" as K,
    cellClassName: "px-3 py-3 text-slate-600 break-words",
    cell: (row) => row.title,
    cellTitle: (row) => row.title,
  };
}

function moneyColumn<K extends AnySortKey>(
  id: K & keyof ComparisonRow,
  label: string,
  cellClassName: string,
  render: (row: ComparisonRow) => string,
  widthClassName = "w-28"
): Column<K> {
  return {
    id,
    label,
    sortKey: id,
    align: "right",
    widthClassName,
    cellClassName,
    cell: render,
  };
}

// Room for a sign, "C$" and five digits in bold.
const SIGNED_WIDTH = "w-32";

const RIGHT = "px-3 py-3 text-right text-slate-900";
const RIGHT_MUTED = "px-3 py-3 text-right text-slate-500";
const RIGHT_STRONG = "px-3 py-3 text-right font-semibold text-slate-900";

// The title column takes what the others leave. The minWidthClassName values in
// CompareDashboard.tsx are the sum of these widths plus 10rem for the title.
export function buildCompareColumns({
  showUsd,
  thresholdPct,
}: {
  showUsd: boolean;
  thresholdPct: number;
}): Column<CompareSortKey>[] {
  const columns: Column<CompareSortKey>[] = [
    skuColumn(),
    titleColumn(),
    moneyColumn("shopifyPrice", "Shopify", RIGHT, (row) => formatCurrency(row.shopifyPrice)),
    moneyColumn("shopifyCost", "Cost", RIGHT_MUTED, (row) => formatCurrency(row.shopifyCost)),
  ];
  if (showUsd) {
    columns.push(
      moneyColumn("marketPriceUsd", "Market USD", RIGHT_MUTED, (row) =>
        formatCurrency(row.marketPriceUsd, "USD")
      )
    );
  }
  columns.push(
    moneyColumn("marketPriceCad", "Market", RIGHT, (row) => formatCurrency(row.marketPriceCad)),
    moneyColumn("difference", "Diff", RIGHT_STRONG, (row) =>
      formatSignedCurrency(row.difference),
      SIGNED_WIDTH
    ),
    {
      id: "differencePct",
      label: "Diff %",
      sortKey: "differencePct",
      align: "right",
      widthClassName: "w-20",
      cellClassName: RIGHT_MUTED,
      cell: (row) => formatPercent(row.differencePct),
    },
    {
      id: "status",
      label: "Status",
      widthClassName: "w-24",
      cellClassName: "px-3 py-3",
      cell: (row) => {
        const status = getPriceStatus(row.differencePct, thresholdPct);
        return (
          <span className={`rounded-full px-2 py-1 text-xs font-semibold ${STATUS_STYLES[status]}`}>
            {status}
          </span>
        );
      },
    }
  );
  return columns;
}

export const SHOPIFY_MARGIN_COLUMNS: readonly Column<ShopifyMarginSortKey>[] = [
  skuColumn(),
  titleColumn(),
  moneyColumn("shopifyPrice", "Shopify", RIGHT, (row) => formatCurrency(row.shopifyPrice)),
  moneyColumn("shopifyCost", "Cost", RIGHT_MUTED, (row) => formatCurrency(row.shopifyCost)),
  moneyColumn("shopifyProfit", "Profit", RIGHT_STRONG, (row) =>
    formatSignedCurrency(row.shopifyProfit),
    SIGNED_WIDTH
  ),
  {
    id: "shopifyMargin",
    label: "Margin",
    sortKey: "shopifyMargin",
    align: "right",
    widthClassName: "w-20",
    cellClassName: RIGHT_MUTED,
    cell: (row) => formatPercent(row.shopifyMargin),
  },
];

export function buildMarketMarginColumns({
  showUsd,
}: {
  showUsd: boolean;
}): Column<MarketMarginSortKey>[] {
  const columns: Column<MarketMarginSortKey>[] = [
    skuColumn(),
    titleColumn(),
    {
      id: "releaseDateMs",
      label: "Release Date",
      sortKey: "releaseDateMs",
      widthClassName: "w-32",
      cellClassName: "px-3 py-3 text-slate-500",
      cell: (row) => formatDateOnly(row.releaseDate),
    },
  ];
  if (showUsd) {
    columns.push(
      moneyColumn("marketPriceUsd", "Market USD", RIGHT_MUTED, (row) =>
        formatCurrency(row.marketPriceUsd, "USD")
      )
    );
  }
  columns.push(
    moneyColumn("marketPriceCad", "Market", RIGHT, (row) => formatCurrency(row.marketPriceCad)),
    moneyColumn("shopifyCost", "Cost", RIGHT_MUTED, (row) => formatCurrency(row.shopifyCost)),
    moneyColumn("marketProfit", "Profit", RIGHT_STRONG, (row) =>
      formatSignedCurrency(row.marketProfit),
      SIGNED_WIDTH
    ),
    moneyColumn("marketProfitPerDay", "Profit / Day", RIGHT_MUTED, (row) =>
      formatSignedCurrency(row.marketProfitPerDay),
      SIGNED_WIDTH
    ),
    {
      id: "marketMargin",
      label: "Margin",
      sortKey: "marketMargin",
      align: "right",
      widthClassName: "w-20",
      cellClassName: RIGHT_MUTED,
      cell: (row) => formatPercent(row.marketMargin),
    }
  );
  return columns;
}
