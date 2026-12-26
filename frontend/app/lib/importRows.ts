/**
 * What the import preview knows about each row: the values to save, what is
 * missing, and what is in the portfolio already. Pure.
 */
import type { HoldingWithProduct, NewHoldingInput, ProductSearchResult } from "../components/Portfolio/types";
import type { Currency } from "./currency";
import type { ImportItem } from "./import";
import type { DateOrder } from "./importFile";
import { paidPrice, toPurchasePriceInput } from "./purchaseCurrency";
import { amountDigits, namesOtherCurrency } from "./typedAmount";
import {
  NOTES_MAX_LEN,
  clampNotes,
  isValidPastDate,
  isValidPrice,
  isValidQuantity,
  maxPurchaseDateKey,
} from "./validation";

export const IMPORT_NOTE = "Imported from Collectr";

/** What the visitor corrected, as typed. A field that is absent is as in the file. */
export type RowEdit = {
  product?: ProductSearchResult | null;
  quantity?: string;
  cost?: string;
  date?: string;
};

/** The values a row would be saved with. Null for what is missing. */
export type RowValues = {
  product: ProductSearchResult | null;
  quantity: number | null;
  cost: number | null;
  date: string | null;
  /** The file has no date, so the holding gets today's. */
  isToday: boolean;
  /** The file has no cost, or 0, so the holding gets the one chosen for such rows. */
  isCostFilled: boolean;
  /** Why the choice for such rows gives this one no cost. */
  costNotFilled: CostNotFilled | null;
};

/** No product chosen yet, no price for it, prices that did not load, or no exchange rate for them. */
export type CostNotFilled = "product" | "price" | "prices" | "rate";

/** What the visitor chose for the whole file. */
export type FileChoices = {
  /** What the costs are in. */
  currency: Currency;
  dateOrder: DateOrder | null;
  /** The cost of a row whose cost the file leaves out, or why there is none. Null: nothing is chosen. */
  missingCost: (product: ProductSearchResult | null) => number | CostNotFilled | null;
};
const NO_CHOICES: FileChoices = { currency: "CAD", dateOrder: null, missingCost: () => null };

const typedNumber = (digits: string | null) => (digits?.trim() ? Number(digits) : Number.NaN);

export function rowValues(
  item: ImportItem,
  edit: RowEdit = {},
  { currency, dateOrder, missingCost }: FileChoices = NO_CHOICES
): RowValues {
  const product = edit.product === undefined ? item.product : edit.product;
  const quantity = edit.quantity === undefined ? item.quantity : typedNumber(edit.quantity);
  const filled = edit.cost === undefined && item.isCostMissing ? missingCost(product) : null;
  const filledCost = typeof filled === "number" ? filled : null;
  const cost = edit.cost === undefined ? (item.cost ?? filledCost) : typedNumber(amountDigits(edit.cost, currency));
  const isToday = edit.date === undefined && item.dateText === "";
  const fromFile = item.dateReadings && dateOrder ? item.dateReadings[dateOrder] : item.date;
  const date = edit.date ?? (isToday ? maxPurchaseDateKey() : fromFile);
  return {
    product,
    quantity: isValidQuantity(quantity) ? quantity : null,
    cost: isValidPrice(cost) ? cost : null,
    date: isValidPastDate(date) ? date : null,
    isToday,
    isCostFilled: filledCost !== null,
    costNotFilled: typeof filled === "string" ? filled : null,
  };
}

const costNotFilledText = (why: CostNotFilled, currency: Currency) =>
  why === "product"
    ? "The file has no cost for it. It gets today's market price once you choose the product."
    : `${
        {
          price: "We have no current price for this product.",
          prices: "Today's price could not be loaded.",
          rate: `We have no exchange rate for today's price in ${currency}.`,
        }[why]
      } Enter what you paid for one, or 0 for a gift.`;

/** Why the row cannot be saved as it is, one sentence per value. A missing product is not among them. */
export function rowProblems(
  item: ImportItem,
  values: RowValues,
  edit: RowEdit = {},
  currency: Currency = NO_CHOICES.currency
): string[] {
  const problems: string[] = [];
  if (values.quantity === null) {
    if (edit.quantity !== undefined) problems.push("Enter a whole number of 1 or more for the quantity.");
    else if (item.quantityText === "") problems.push("The file has no quantity. Enter how many you have.");
    else if (Number(item.quantityText) === 0) problems.push("The file says you have 0 of these.");
    else problems.push(`We can't use the quantity "${item.quantityText}". Enter how many you have.`);
  }
  if (values.cost === null) {
    if (edit.cost !== undefined && namesOtherCurrency(edit.cost, currency)) {
      problems.push(`The costs of this file are in ${currency}. Enter the cost in ${currency}.`);
    } else if (edit.cost !== undefined) problems.push("Enter what you paid for one, such as 129.99, or 0 for a gift.");
    else if (values.costNotFilled !== null) problems.push(costNotFilledText(values.costNotFilled, currency));
    else if (item.costText === "") problems.push("The file has no cost. Enter what you paid for one, or 0 for a gift.");
    else if (item.isCostMissing) problems.push("The file says the cost is 0. Enter what you paid for one, or 0 for a gift.");
    else problems.push(`We can't use the cost "${item.costText}". Enter what you paid for one.`);
  }
  if (values.date === null) {
    if (edit.date !== undefined) problems.push("Enter the day you bought it, today at the latest.");
    else if (item.dateReadings) problems.push(`Choose at the top how to read the date ${item.dateText}.`);
    else problems.push(`We can't use the date "${item.dateText}". Enter the day you bought it.`);
  }
  return problems;
}

export type ReadyValues = { product: ProductSearchResult; quantity: number; cost: number; date: string };

export function isReady(values: RowValues): values is RowValues & ReadyValues {
  return values.product !== null && values.quantity !== null && values.cost !== null && values.date !== null;
}

/**
 * The name may mean several units, and the visitor has not said how many there
 * are and what one of them cost.
 */
export const isUnitUnclear = (item: Pick<ImportItem, "unitDoubt">, edit: RowEdit = {}) =>
  item.unitDoubt !== null && (edit.quantity === undefined || edit.cost === undefined);

/**
 * "saved": this import saved the row. The server said so, or its answer was
 * lost and the holding is there now. "same": the holding is in the portfolio
 * already. "changed": an earlier import put this product there with another
 * quantity, cost or date, as happens when a newer export of the same collection
 * is imported.
 */
export type InPortfolio = "saved" | "same" | "changed";

/** A row this import has sent, with the holdings there were before that. */
export type SentRow = { before: ReadonlySet<number>; isAnswered: boolean };

type FileRow = { id: number; values: RowValues; sent: SentRow | null };
type RowOfProduct = FileRow & { values: { product: ProductSearchResult } };

const hasCostOf = (holding: HoldingWithProduct, cost: number | null) =>
  cost !== null && Math.abs(paidPrice(holding).amount - cost) < 0.005;
const distance = (a: number | null, b: number) => (a === null ? Number.POSITIVE_INFINITY : Math.abs(a - b));

/**
 * How badly a row fits a holding that it does not match, the most important
 * reason first. Of the values a newer export leaves alone, the date says more
 * than the cost, and a date that the file does not have more than another date.
 * A row that cannot be saved must not hide one that fits as well: one more in a
 * lot changes its average cost too. Yet it can be the holding, with a cost that
 * was typed at the first import, so a new purchase does not go before it. The
 * rest only decides between equals, so that the order of the file never does.
 */
function misfit({ values }: FileRow, holding: HoldingWithProduct): number[] {
  const { quantity, cost } = values;
  // Today's date stands in for the one that the file does not have.
  const date = values.isToday ? null : values.date;
  return [
    date === holding.purchase_date ? 0 : 1,
    hasCostOf(holding, cost) ? 0 : 1,
    date === null ? 0 : 1,
    isReady(values) ? 0 : 1,
    quantity === holding.quantity ? 0 : 1,
    distance(date === null ? null : Date.parse(date), Date.parse(holding.purchase_date)),
    distance(cost, paidPrice(holding).amount),
    distance(quantity, holding.quantity),
    -(quantity ?? 0),
    -(cost ?? 0),
    date === null ? 0 : -Date.parse(date),
  ];
}
function compareMisfits(a: number[], b: number[]): number {
  const at = a.findIndex((value, i) => value !== b[i]);
  return at < 0 ? 0 : a[at] < b[at] ? -1 : 1;
}

/** 1,000 rows against 1,000 holdings of one product took two seconds, after every change in the dialog. */
const MAX_PAIRS_PER_PRODUCT = 10_000;

/** Which of the rows take one of the holdings, all of one product. The closest pairs belong together. */
function rowsThatChanged(rows: readonly RowOfProduct[], holdings: readonly HoldingWithProduct[]): RowOfProduct[] {
  if (rows.length * holdings.length > MAX_PAIRS_PER_PRODUCT) {
    // The oldest rows were in the file the longest. What is new has the latest dates.
    const byAge = (a: RowOfProduct, b: RowOfProduct) =>
      Number(isReady(b.values)) - Number(isReady(a.values)) ||
      (a.values.date ?? "").localeCompare(b.values.date ?? "") ||
      (b.values.quantity ?? 0) - (a.values.quantity ?? 0) ||
      (b.values.cost ?? 0) - (a.values.cost ?? 0);
    return [...rows].sort(byAge).slice(0, holdings.length);
  }
  const pairs = rows.flatMap((row) => holdings.map((holding) => ({ row, holding, misfit: misfit(row, holding) })));
  const taken = new Set<HoldingWithProduct>();
  const changed = new Set<RowOfProduct>();
  for (const { row, holding } of pairs.sort((a, b) => compareMisfits(a.misfit, b.misfit))) {
    if (changed.has(row) || taken.has(holding)) continue;
    taken.add(holding);
    changed.add(row);
  }
  return [...changed];
}

/**
 * The rows that seem to be in the portfolio already. Every holding answers for
 * one row, so a file with two equal rows needs two equal holdings. The currency
 * of the cost is not compared: 400 is the same row whether it was read as CAD
 * or as USD the first time. The order of the rows makes no difference.
 */
export function findInPortfolio(
  rows: ReadonlyArray<FileRow>,
  holdings: readonly HoldingWithProduct[]
): Map<number, InPortfolio> {
  const unused = new Map<number, HoldingWithProduct[]>();
  for (const holding of holdings) {
    const list = unused.get(holding.product_id);
    if (list) list.push(holding);
    else unused.set(holding.product_id, [holding]);
  }
  const take = (productId: number, fits: (holding: HoldingWithProduct) => boolean): boolean => {
    const list = unused.get(productId) ?? [];
    const at = list.findIndex(fits);
    if (at >= 0) list.splice(at, 1);
    return at >= 0;
  };
  /** Takes a holding with the values of the row. Without a date in the file, today's first and then any. */
  const takeSame = ({ values }: RowOfProduct, isAllowed: (holding: HoldingWithProduct) => boolean) => {
    const isSame = (holding: HoldingWithProduct) =>
      isAllowed(holding) && holding.quantity === values.quantity && hasCostOf(holding, values.cost);
    return (
      take(values.product.id, (holding) => isSame(holding) && holding.purchase_date === values.date) ||
      (values.isToday && take(values.product.id, isSame))
    );
  };

  const found = new Map<number, InPortfolio>();
  let open = rows.filter((row): row is RowOfProduct => row.values.product !== null);
  // First what this dialog has saved, then what it may have.
  const rank = ({ sent }: FileRow) => (sent === null ? 2 : sent.isAnswered ? 0 : 1);
  // A row without a date fits a holding of any day, so the others choose first.
  const byDate = (a: FileRow, b: FileRow) => Number(a.values.isToday) - Number(b.values.isToday);
  open.sort((a, b) => rank(a) - rank(b) || byDate(a, b));
  open = open.filter((row) => {
    const { id, sent } = row;
    if (sent === null || !takeSame(row, (holding) => !sent.before.has(holding.id))) return true;
    found.set(id, "saved");
    return false;
  });
  open.sort((a, b) => byDate(a, b) || rank(a) - rank(b));
  open = open.filter((row) => {
    const isThere = takeSame(row, () => true);
    if (row.sent?.isAnswered) found.set(row.id, "saved");
    else if (isThere) found.set(row.id, "same");
    return !found.has(row.id);
  });

  // What is left has changed, or is new.
  const rowsLeft = new Map<number, RowOfProduct[]>();
  for (const row of open) {
    const list = rowsLeft.get(row.values.product.id);
    if (list) list.push(row);
    else rowsLeft.set(row.values.product.id, [row]);
  }
  for (const [productId, productRows] of rowsLeft) {
    const imported = (unused.get(productId) ?? []).filter((holding) => holding.notes?.startsWith(IMPORT_NOTE));
    for (const { id } of rowsThatChanged(productRows, imported)) found.set(id, "changed");
  }
  return found;
}

/** The note a row is saved with, before it is cut to the limit. */
const noteOf = ({ notes }: Pick<ImportItem, "notes">) => (notes ? `${IMPORT_NOTE}. ${notes}` : IMPORT_NOTE);
export const isNoteCut = (item: Pick<ImportItem, "notes">) => noteOf(item).length > NOTES_MAX_LEN;

export function toHolding(item: ImportItem, values: ReadyValues, currency: Currency): NewHoldingInput {
  return {
    product_id: values.product.id,
    quantity: values.quantity,
    ...toPurchasePriceInput(values.cost, currency),
    purchase_date: values.date,
    notes: clampNotes(noteOf(item)),
    client_idempotency_key: item.key,
  };
}

/** The Collectr portfolios of the file with their number of rows, in file order. */
export function portfoliosOf(items: readonly ImportItem[]): Array<{ name: string; rows: number }> {
  const counts = new Map<string, number>();
  for (const { portfolio } of items) counts.set(portfolio, (counts.get(portfolio) ?? 0) + 1);
  return [...counts].map(([name, rows]) => ({ name, rows }));
}
