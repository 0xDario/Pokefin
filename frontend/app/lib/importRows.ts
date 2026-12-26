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

const IMPORT_NOTE = "Imported from Collectr";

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
 * already. "changed": the product is there with another quantity or cost, bought
 * on the same day or, when the file has no date, on any day. That happens when a
 * newer export of the same collection is imported.
 */
export type InPortfolio = "saved" | "same" | "changed";

export type Findings = {
  found: ReadonlyMap<number, InPortfolio>;
  /**
   * For a row that looks new, although the portfolio holds the product from
   * another day: how many it holds.
   */
  held: ReadonlyMap<number, number>;
};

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
function misfit(row: FileRow, holding: HoldingWithProduct): number[] {
  const { values } = row;
  const { quantity, cost } = values;
  const date = dateInFile(row);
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
    date === null ? (values.isToday ? 0 : 1) : -Date.parse(date),
  ];
}
function compareMisfits(a: number[], b: number[]): number {
  const at = a.findIndex((value, i) => value !== b[i]);
  return at < 0 ? 0 : a[at] < b[at] ? -1 : 1;
}

/** The date the file gives the row. Null: none, or one that cannot be read. */
const dateInFile = ({ values }: FileRow) => (values.isToday ? null : values.date);

/** 1,000 rows against 1,000 holdings of one product took two seconds, after every change in the dialog. */
const MAX_PAIRS_PER_PRODUCT = 10_000;

type Pair = [row: RowOfProduct, holding: HoldingWithProduct];

/** Which rows belong to which holdings. The closest pairs belong together. */
function closestPairs(rows: readonly RowOfProduct[], holdings: readonly HoldingWithProduct[]): Pair[] {
  const taken = new Set<RowOfProduct | HoldingWithProduct>();
  return rows
    .flatMap((row) => holdings.map((holding) => ({ pair: [row, holding] as Pair, misfit: misfit(row, holding) })))
    .sort((a, b) => compareMisfits(a.misfit, b.misfit))
    .flatMap(({ pair }) => {
      if (pair.some((one) => taken.has(one))) return [];
      pair.forEach((one) => taken.add(one));
      return [pair];
    });
}

/** The same for very many: the largest belong together. The order of the file makes no difference here either. */
function pairsBySize(rows: readonly RowOfProduct[], holdings: readonly HoldingWithProduct[]): Pair[] {
  const size = ({ values }: RowOfProduct) => [
    isReady(values) ? 0 : 1, -(values.quantity ?? 0), -(values.cost ?? 0), values.isToday ? 0 : 1,
  ];
  const rowsBySize = [...rows].sort((a, b) => compareMisfits(size(a), size(b)));
  const holdingsBySize = [...holdings].sort(
    (a, b) => b.quantity - a.quantity || paidPrice(b).amount - paidPrice(a).amount
  );
  return rowsBySize.slice(0, holdings.length).map((row, i) => [row, holdingsBySize[i]]);
}

function groupBy<K, T>(list: Iterable<T>, keyOf: (item: T) => K): Map<K, T[]> {
  const groups = new Map<K, T[]>();
  for (const item of list) {
    const key = keyOf(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return groups;
}

/**
 * Which of the rows, all of one product, are a changed holding, and the holdings
 * that are left. The date decides, and not the note of the holding, which anybody
 * can edit: from another day, the row is another purchase. A row without a date
 * may be any holding, so the others choose first.
 */
function findChanged(rows: readonly RowOfProduct[], holdings: readonly HoldingWithProduct[]) {
  const changed = new Set<RowOfProduct>();
  const left = new Set(holdings);
  const holdingsOf = groupBy(holdings, (holding) => holding.purchase_date);
  const rowsOf = [...groupBy(rows, dateInFile)].sort(([a], [b]) => Number(a === null) - Number(b === null));
  const pairs = rowsOf.reduce(
    (sum, [date, some]) => sum + some.length * (date === null ? holdings : (holdingsOf.get(date) ?? [])).length,
    0
  );
  const pairUp = pairs > MAX_PAIRS_PER_PRODUCT ? pairsBySize : closestPairs;
  for (const [date, some] of rowsOf) {
    for (const [row, holding] of pairUp(some, date === null ? [...left] : (holdingsOf.get(date) ?? []))) {
      changed.add(row);
      left.delete(holding);
    }
  }
  return { changed, left };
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
): Findings {
  const unused = groupBy(holdings, (holding) => holding.product_id);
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
  const held = new Map<number, number>();
  for (const [productId, productRows] of groupBy(open, (row) => row.values.product.id)) {
    const { changed, left } = findChanged(productRows, unused.get(productId) ?? []);
    for (const row of changed) found.set(row.id, "changed");
    if (left.size === 0) continue;
    const quantity = holdings.reduce((sum, h) => (h.product_id === productId ? sum + h.quantity : sum), 0);
    for (const row of productRows) if (!changed.has(row)) held.set(row.id, quantity);
  }
  return { found, held };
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
