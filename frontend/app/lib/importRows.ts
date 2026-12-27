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

/** Whether the visitor changed what the file says. A product can also be there because its price arrived. */
export const isCorrected = (item: Pick<ImportItem, "product">, { product, quantity, cost, date }: RowEdit = {}) =>
  (product !== undefined && product?.id !== item.product?.id) || [quantity, cost, date].some((typed) => typed !== undefined);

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
 * on the same day or, when the file has no date, on any day. "otherDate": it is
 * there, bought on another day. Both happen when a newer export of the same
 * collection is imported, or when the holding was corrected. "otherProduct":
 * another product of the set is there with the same date, quantity and cost, as
 * when the product was corrected at an earlier import.
 */
export type InPortfolio = "saved" | "same" | "changed" | "otherDate" | "otherProduct";

export type Findings = {
  found: ReadonlyMap<number, InPortfolio>;
  /**
   * For a row that looks new, although the portfolio holds the product from
   * another day: how many it holds.
   */
  held: ReadonlyMap<number, number>;
  /** For an "otherProduct" row: the holding with that product. */
  otherProduct: ReadonlyMap<number, HoldingWithProduct>;
};

/** A row this import has sent, with the holdings there were before that. */
export type SentRow = { before: ReadonlySet<number>; isAnswered: boolean };

type FileRow = {
  id: number;
  values: RowValues;
  sent: SentRow | null;
  /** Its Collectr portfolio is switched off. */
  isOff: boolean;
};
type RowOfProduct = FileRow & { values: { product: ProductSearchResult } };

const hasCostOf = (holding: HoldingWithProduct, cost: number | null) =>
  cost !== null && Math.abs(paidPrice(holding).amount - cost) < 0.005;
const distance = (a: number | null, b: number) => (a === null ? Number.POSITIVE_INFINITY : Math.abs(a - b));

/** The date the file gives the row. Null: none, or one that cannot be read. */
const dateInFile = ({ values }: FileRow) => (values.isToday ? null : values.date);

const isSameSet = (row: RowOfProduct, { products }: HoldingWithProduct) =>
  row.values.product.sets != null && row.values.product.sets.name === products?.sets?.name;

const isSameDay = (row: FileRow, holding: HoldingWithProduct) => dateInFile(row) === holding.purchase_date;
const hasValuesOf = ({ values }: FileRow, holding: HoldingWithProduct) =>
  values.quantity === holding.quantity && hasCostOf(holding, values.cost);

/**
 * How badly a row fits a holding that it does not match, the most important
 * reason first. Of the values a newer export leaves alone, the date says more
 * than the cost, and a date that the file does not have more than another date,
 * unless that is all that differs. A row that cannot be saved must not hide one that fits as well: one more in a
 * lot changes its average cost too. Yet it can be the holding, with a cost that
 * was typed at the first import, so a new purchase does not go before it. The
 * rest only decides between equals, so that the order of the file never does.
 * There a row that can be imported goes first: taken for new, it is added twice.
 */
function misfit(row: FileRow, holding: HoldingWithProduct): number[] {
  const { values } = row;
  const { quantity, cost } = values;
  const date = dateInFile(row);
  return [
    date === holding.purchase_date ? 0 : 1,
    hasValuesOf(row, holding) ? 0 : hasCostOf(holding, cost) ? 1 : 2,
    date === null ? 0 : 1,
    isReady(values) ? 0 : 1,
    quantity === holding.quantity ? 0 : 1,
    row.isOff ? 1 : 0,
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

/**
 * Whether the row can be this holding, changed since. Another day is another
 * purchase, unless only the date differs or an import has put the holding there.
 * Anybody can edit the note, so without it the other reasons still count.
 */
const canBe = (row: FileRow, holding: HoldingWithProduct) =>
  dateInFile(row) === null ||
  isSameDay(row, holding) ||
  hasValuesOf(row, holding) ||
  (holding.notes?.startsWith(IMPORT_NOTE) ?? false);

/** 1,000 rows against 1,000 holdings of one product took two seconds, after every change in the dialog. */
const MAX_PAIRS_PER_PRODUCT = 10_000;

/**
 * Which of the rows, all of one product, are which of the holdings. The closest
 * pairs belong together, and a row makes room for one that can be no other
 * holding: a row without a holding is a new purchase, and would be added.
 */
function findChanged(
  rows: readonly RowOfProduct[],
  holdings: readonly HoldingWithProduct[]
): Map<RowOfProduct, HoldingWithProduct> {
  if (rows.length * holdings.length > MAX_PAIRS_PER_PRODUCT) return findChangedAmongMany(rows, holdings);
  const changed = new Map<RowOfProduct, HoldingWithProduct>();
  const rowOf = new Map<HoldingWithProduct, RowOfProduct>();
  const pair = (row: RowOfProduct, holding: HoldingWithProduct) => {
    changed.set(row, holding);
    rowOf.set(holding, row);
  };
  const pairs = rows
    .flatMap((row) =>
      holdings
        .filter((holding) => canBe(row, holding))
        .map((holding) => ({ row, holding, misfit: misfit(row, holding) }))
    )
    .sort((a, b) => compareMisfits(a.misfit, b.misfit));
  for (const { row, holding } of pairs) {
    if (!changed.has(row) && !rowOf.has(holding)) pair(row, holding);
  }

  const optionsOf = groupBy(pairs, ({ row }) => row);
  /** Finds the row a holding, if need be by moving other rows to another holding that they can be. */
  const makeRoom = (row: RowOfProduct, tried: Set<HoldingWithProduct>): boolean =>
    optionsOf.get(row)!.some(({ holding }) => {
      if (tried.has(holding)) return false;
      tried.add(holding);
      const other = rowOf.get(holding);
      if (other !== undefined && !makeRoom(other, tried)) return false;
      pair(row, holding);
      return true;
    });
  for (const row of optionsOf.keys()) {
    if (rowOf.size === holdings.length) break;
    if (!changed.has(row)) makeRoom(row, new Set());
  }
  return changed;
}

/**
 * The same for very many: the best reason first, then the oldest rows, which were
 * in the file the longest, and then the largest. The order of the file makes no
 * difference here either.
 */
function findChangedAmongMany(rows: readonly RowOfProduct[], holdings: readonly HoldingWithProduct[]) {
  const rank = (row: RowOfProduct) => {
    const { quantity, cost } = row.values;
    const date = dateInFile(row);
    return [
      isReady(row.values) ? 0 : 1,
      row.isOff ? 1 : 0,
      date === null ? Number.NEGATIVE_INFINITY : Date.parse(date),
      -(quantity ?? 0),
      -(cost ?? 0),
    ];
  };
  const sortedRows = rows
    .map((row) => ({ row, rank: rank(row) }))
    .sort((a, b) => compareMisfits(a.rank, b.rank));
  const left = new Set(
    [...holdings].sort((a, b) => b.quantity - a.quantity || paidPrice(b).amount - paidPrice(a).amount)
  );
  const changed = new Map<RowOfProduct, HoldingWithProduct>();
  for (const fits of [isSameDay, hasValuesOf, canBe]) {
    for (const { row } of sortedRows) {
      if (changed.has(row)) continue;
      for (const holding of left) {
        if (!fits(row, holding)) continue;
        changed.set(row, holding);
        left.delete(holding);
        break;
      }
    }
  }
  return changed;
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
 * The rows that seem to be in the portfolio already. Every holding answers for
 * one row, so a file with two equal rows needs two equal holdings. The currency
 * of the cost is not compared: 400 is the same row whether it was read as CAD
 * or as USD the first time. The order of the rows makes no difference.
 *
 * Rows of a portfolio that is switched off take part, because the holdings that
 * came from them are not those of the other rows.
 */
export function findInPortfolio(
  rows: ReadonlyArray<FileRow>,
  holdings: readonly HoldingWithProduct[]
): Findings {
  const unused = groupBy(holdings, (holding) => holding.product_id);
  const take = (row: RowOfProduct, fits: (holding: HoldingWithProduct) => boolean): boolean => {
    const list = unused.get(row.values.product.id) ?? [];
    const at = list.findIndex((holding) => hasValuesOf(row, holding) && fits(holding));
    if (at >= 0) list.splice(at, 1);
    return at >= 0;
  };
  /** Of the row's day, which is today when the file has no date. */
  const takeOfDay = (row: RowOfProduct, isAllowed: (holding: HoldingWithProduct) => boolean) =>
    take(row, (holding) => isAllowed(holding) && holding.purchase_date === row.values.date);
  /** Without a date in the file, any day will do. */
  const takeOfAnyDay = (row: RowOfProduct, isAllowed: (holding: HoldingWithProduct) => boolean) =>
    row.values.isToday && take(row, isAllowed);

  const found = new Map<number, InPortfolio>();
  let open = rows.filter((row): row is RowOfProduct => row.values.product !== null);
  // First what this dialog has saved, then what it may have.
  const rank = ({ sent }: FileRow) => (sent === null ? 2 : sent.isAnswered ? 0 : 1);
  // A row without a date fits a holding of any day, so the others choose first.
  const byDate = (a: FileRow, b: FileRow) => Number(a.values.isToday) - Number(b.values.isToday);
  open.sort((a, b) => rank(a) - rank(b) || byDate(a, b));
  open = open.filter((row) => {
    const { id, sent } = row;
    if (sent === null) return true;
    const isNew = (holding: HoldingWithProduct) => !sent.before.has(holding.id);
    if (!takeOfDay(row, isNew) && !takeOfAnyDay(row, isNew)) return true;
    found.set(id, "saved");
    return false;
  });
  // Of equal rows, one that can be imported goes first: the other one is not on screen.
  open.sort((a, b) => Number(a.isOff) - Number(b.isOff) || byDate(a, b) || rank(a) - rank(b));
  for (const takeSame of [takeOfDay, takeOfAnyDay]) {
    open = open.filter((row) => {
      if (!takeSame(row, () => true)) return true;
      found.set(row.id, row.sent?.isAnswered ? "saved" : "same");
      return false;
    });
  }
  open = open.filter(({ id, sent }) => {
    if (sent?.isAnswered) found.set(id, "saved");
    return !sent?.isAnswered;
  });

  // What is left has changed, or is new.
  const held = new Map<number, number>();
  for (const [productId, productRows] of groupBy(open, (row) => row.values.product.id)) {
    const unusedOnes = unused.get(productId) ?? [];
    const changed = findChanged(productRows, unusedOnes);
    const claimed = new Set(changed.values());
    unused.set(productId, unusedOnes.filter((holding) => !claimed.has(holding)));
    for (const [row, holding] of changed) {
      found.set(row.id, dateInFile(row) === null || isSameDay(row, holding) ? "changed" : "otherDate");
    }
    if (changed.size === unusedOnes.length) continue;
    const quantity = holdings.reduce((sum, h) => (h.product_id === productId ? sum + h.quantity : sum), 0);
    for (const row of productRows) if (!changed.has(row)) held.set(row.id, quantity);
  }

  // Now nobody else can be a holding that is left: maybe its product was corrected.
  const otherProduct = new Map<number, HoldingWithProduct>();
  const left = groupBy([...unused.values()].flat(), (holding) => holding.purchase_date);
  for (const row of open) {
    const date = dateInFile(row);
    if (found.has(row.id) || date === null) continue;
    const ofDay = left.get(date) ?? [];
    const at = ofDay.findIndex((holding) => hasValuesOf(row, holding) && isSameSet(row, holding));
    if (at < 0) continue;
    otherProduct.set(row.id, ofDay.splice(at, 1)[0]);
    found.set(row.id, "otherProduct");
    held.delete(row.id);
  }
  return { found, held, otherProduct };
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
