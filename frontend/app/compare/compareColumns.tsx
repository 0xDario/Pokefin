import type { Currency } from "../lib/currency";
import { formatDateOnly, formatMoney } from "../lib/format";
import type { SortValue } from "../lib/sorting";
import type { SortableColumn } from "../components/SortableTable/SortableTable";
import { calculateProfit, getPriceStatus, roundPercent, type ComparisonRow, type MatchedBy, type PriceStatus, type RowStatus } from "./compareMath";

// Page convention: missing values render as an em dash character.
const MISSING = "\u2014";

/** Prints CAD amounts in the visitor's currency. */
export type CadFormat = {
  amount: (cad: number | null) => string;
  /** With a "+" when it is more than nothing. */
  signed: (cad: number | null) => string;
  /** How much more the first amount is than the second. */
  gap: (cad: number | null, less: number | null) => string;
};

// Shopify prices, costs and every derived figure of a row are CAD; only
// marketPriceUsd is USD. Without a rate CAD amounts stay in CAD.
export function createCadFormat(currency: Currency, exchangeRate: number | null): CadFormat {
  const rate = currency === "USD" ? exchangeRate : null;
  const print = (value: number | null, signed = false) =>
    formatMoney(value, rate === null ? "CAD" : "USD", { signed, missing: MISSING });
  const shown = (cad: number | null) => (cad === null || rate === null ? cad : cad / rate);
  // A gap under half a cent is no gap: "C$0.00", not "+C$0.00".
  const printSigned = (value: number | null) => print(value, /[1-9]/.test(print(value)));
  // Two converted amounts, each rounded, have to give the difference beside them:
  // US$69.56 less US$27.82 is US$41.74.
  const asPrinted = (cad: number | null) =>
    cad === null || rate === null ? cad : Number(print(shown(cad)).replace(/[^\d.-]/g, ""));
  return {
    amount: (cad) => print(shown(cad)),
    signed: (cad) => printSigned(shown(cad)),
    gap: (cad, less) => printSigned(calculateProfit(asPrinted(cad), asPrinted(less))),
  };
}

const formatMarketUsd = (row: ComparisonRow) =>
  formatMoney(row.marketPriceUsd, "USD", { missing: MISSING });

export function formatPercent(value: number | null): string {
  if (value === null || Number.isNaN(value)) return MISSING;
  // "+ 0" turns -0 into 0.
  return `${(roundPercent(value) + 0).toFixed(1)}%`;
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

export type NotComparedSortKey = "line" | "sku" | "title" | "shopifyPrice" | "reason";

type AnySortKey = CompareSortKey | ShopifyMarginSortKey | MarketMarginSortKey | NotComparedSortKey;
type Column<K extends AnySortKey> = SortableColumn<ComparisonRow, K>;

/** Called with the row whose product the seller wants to change. */
export type ChooseProduct = (row: ComparisonRow) => void;

// What the seller can act on comes first.
const STATUS_ORDER: Record<RowStatus, number> = {
  check: 0,
  noStorePrice: 1,
  noMarketPrice: 2,
  leftOut: 3,
  unmatched: 4,
  compared: 5,
};

/** Every other sort key is a number, string or null field of ComparisonRow. */
export function comparisonSortValue(row: ComparisonRow, key: AnySortKey): SortValue {
  if (key === "reason") return `${STATUS_ORDER[row.status]} ${row.reason}`;
  const value = row[key];
  return typeof value === "number" || typeof value === "string" ? value : null;
}

export function comparisonRowKey(row: ComparisonRow): string {
  return String(row.line);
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
    cell: (row) => row.sku || MISSING,
  };
}

const MATCHED_BY: Record<MatchedBy, string> = {
  SKU: "matched by SKU",
  title: "matched by title",
  you: "chosen by you",
};

const TEXT_BUTTON =
  "font-semibold text-[var(--pf-pokeblue)] underline underline-offset-2 hover:no-underline focus:outline-hidden focus-visible:ring-2 focus-visible:ring-[var(--pf-pokeblue)]";

/** The shop's title and, under it, the product it was matched to and how. */
function titleColumn<K extends AnySortKey>(onChoose: ChooseProduct): Column<K> {
  return {
    id: "title",
    label: "Title",
    sortKey: "title" as K,
    rowHeader: true,
    cellClassName: "px-3 py-3 text-slate-600 break-words",
    cell: (row) => (
      <>
        <span className="text-slate-900">{row.title}</span>
        {row.product && row.matchedBy && row.status !== "check" && (
          <span className="mt-1 block text-xs text-slate-600">
            {/* A new tab, so that nothing that happens to the product's page can
                cost the seller the file and the choices made for it. */}
            <a
              href={`/product/${row.product.id}`}
              target="_blank"
              rel="noopener"
              aria-label={`${row.productName} (opens in a new tab)`}
              className="underline underline-offset-2 hover:no-underline"
            >
              {row.productName}
            </a>
            <span>{`, ${MATCHED_BY[row.matchedBy]}.`}</span>{" "}
            <button
              type="button"
              onClick={() => onChoose(row)}
              aria-label={`Change the product for ${row.title}`}
              className={TEXT_BUTTON}
            >
              Change
            </button>
          </span>
        )}
      </>
    ),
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

// Room for a sign, "US$" and five digits in bold.
const SIGNED_WIDTH = "w-32";

const RIGHT = "px-3 py-3 text-right text-slate-900";
const RIGHT_MUTED = "px-3 py-3 text-right text-slate-500";
const RIGHT_STRONG = "px-3 py-3 text-right font-semibold text-slate-900";

// The title column takes what the others leave. The minWidthClassName values in
// CompareDashboard.tsx are the sum of these widths plus 14rem for the title.
export function buildCompareColumns({
  money,
  showUsd,
  thresholdPct,
  onChoose,
}: {
  money: CadFormat;
  showUsd: boolean;
  thresholdPct: number;
  onChoose: ChooseProduct;
}): Column<CompareSortKey>[] {
  const columns: Column<CompareSortKey>[] = [
    skuColumn(),
    titleColumn(onChoose),
    moneyColumn("shopifyPrice", "Shopify", RIGHT, (row) => money.amount(row.shopifyPrice)),
    moneyColumn("shopifyCost", "Cost", RIGHT_MUTED, (row) => money.amount(row.shopifyCost)),
  ];
  if (showUsd) {
    columns.push(
      moneyColumn("marketPriceUsd", "Market USD", RIGHT_MUTED, formatMarketUsd)
    );
  }
  columns.push(
    moneyColumn("marketPriceCad", "Market", RIGHT, (row) => money.amount(row.marketPriceCad)),
    moneyColumn("difference", "Diff", RIGHT_STRONG, (row) =>
      money.gap(row.shopifyPrice, row.marketPriceCad),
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
        const status = getPriceStatus(row, thresholdPct);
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

export function buildShopifyMarginColumns({
  money,
  onChoose,
}: {
  money: CadFormat;
  onChoose: ChooseProduct;
}): Column<ShopifyMarginSortKey>[] {
  return [
    skuColumn(),
    titleColumn(onChoose),
    moneyColumn("shopifyPrice", "Shopify", RIGHT, (row) => money.amount(row.shopifyPrice)),
    moneyColumn("shopifyCost", "Cost", RIGHT_MUTED, (row) => money.amount(row.shopifyCost)),
    moneyColumn("shopifyProfit", "Profit", RIGHT_STRONG, (row) =>
      money.gap(row.shopifyPrice, row.shopifyCost),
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
}

export function buildMarketMarginColumns({
  money,
  showUsd,
  onChoose,
}: {
  money: CadFormat;
  showUsd: boolean;
  onChoose: ChooseProduct;
}): Column<MarketMarginSortKey>[] {
  const columns: Column<MarketMarginSortKey>[] = [
    skuColumn(),
    titleColumn(onChoose),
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
      moneyColumn("marketPriceUsd", "Market USD", RIGHT_MUTED, formatMarketUsd)
    );
  }
  columns.push(
    moneyColumn("marketPriceCad", "Market", RIGHT, (row) => money.amount(row.marketPriceCad)),
    moneyColumn("shopifyCost", "Cost", RIGHT_MUTED, (row) => money.amount(row.shopifyCost)),
    moneyColumn("marketProfit", "Profit", RIGHT_STRONG, (row) =>
      money.gap(row.marketPriceCad, row.shopifyCost),
      SIGNED_WIDTH
    ),
    moneyColumn("marketProfitPerDay", "Profit / Day", RIGHT_MUTED, (row) =>
      money.signed(row.marketProfitPerDay),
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

const ACTION_BUTTON =
  "rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:border-slate-400 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-[var(--pf-pokeblue)]";

const STATUS_LABELS: Record<RowStatus, string> = {
  compared: "Compared",
  check: "Needs your check",
  noMarketPrice: "No market price",
  noStorePrice: "No store price",
  leftOut: "Left out",
  unmatched: "Not matched",
};

// The other rows wait for a price, not for a product.
const CAN_CHOOSE: readonly RowStatus[] = ["check", "leftOut", "unmatched"];

/** The rows missing from the comparison, why, and what the seller can do about it. */
export function buildNotComparedColumns({
  money,
  onChoose,
  onAccept,
}: {
  money: CadFormat;
  onChoose: ChooseProduct;
  /** The seller agrees with the suggestion. */
  onAccept: ChooseProduct;
}): Column<NotComparedSortKey>[] {
  const title = titleColumn<NotComparedSortKey>(onChoose);
  return [
    {
      id: "line",
      label: "Row",
      sortKey: "line",
      widthClassName: "w-20",
      cellClassName: "px-3 py-3 text-slate-600",
      cell: (row) => row.line,
    },
    {
      ...title,
      // The reason and the buttons sit under the title: on a phone a column of
      // their own would be out of sight.
      cell: (row) => (
        <>
          {title.cell(row)}
          <span className="mt-1 block text-xs">{row.reason}</span>
          {row.status === "check" && row.product && (
            <span className="mt-1 block font-semibold text-slate-900">{`Is it ${row.productName}?`}</span>
          )}
          {CAN_CHOOSE.includes(row.status) && (
            <span className="mt-2 flex flex-wrap gap-2">
              {row.status === "check" && row.product && (
                <button
                  type="button"
                  onClick={() => onAccept(row)}
                  aria-label={`Yes, compare it: ${row.title} is ${row.productName}`}
                  className={ACTION_BUTTON}
                >
                  Yes, compare it
                </button>
              )}
              <button
                type="button"
                onClick={() => onChoose(row)}
                aria-label={`Choose product for ${row.title}`}
                className={ACTION_BUTTON}
              >
                Choose product
              </button>
            </span>
          )}
        </>
      ),
    },
    skuColumn(),
    moneyColumn("shopifyPrice", "Shopify", RIGHT, (row) => money.amount(row.shopifyPrice)),
    {
      id: "reason",
      label: "Status",
      sortKey: "reason",
      widthClassName: "w-40",
      cellClassName: "px-3 py-3 text-slate-600",
      cell: (row) => STATUS_LABELS[row.status],
    },
  ];
}
