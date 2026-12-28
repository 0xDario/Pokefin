/**
 * Reads a Collectr CSV export. Pure, so every rule is unit tested
 * (lib/__tests__/importFile.test.ts).
 *
 * Nothing is guessed: a cost, quantity or date that cannot be read comes back
 * as null with the text of the file, and the preview asks for it.
 */
import { openQuoteText, readCsv } from "./csv";
import type { Currency } from "./currency";
import { formatInteger } from "./format";
import {
  PRICE_MAX,
  PRICE_MIN,
  isFiniteInRange,
  isValidPastDate,
  isValidQuantity,
} from "./validation";

export const CSV_MAX_BYTES = 2 * 1024 * 1024; // 2 MiB
export const CSV_MAX_ROWS = 10_000;

/** Which number comes first in a date such as 6/8/2025. */
export type DateOrder = "mdy" | "dmy";
/** Both ways to read such a date. Null for a reading that is no possible purchase date. */
export type DateReadings = Record<DateOrder, string | null>;

export type CollectrRow = {
  /** The row's number as a spreadsheet shows it (the header is row 1). */
  line: number;
  portfolio: string;
  category: string;
  set: string;
  productName: string;
  variance: string;
  /** It has a card number, a rarity or a grade, as single cards do. */
  looksLikeCard: boolean;
  /** What the file says, for the visitor. */
  quantityText: string;
  costText: string;
  dateText: string;
  /** Null: missing, or not a usable value. */
  quantity: number | null;
  /** What one unit cost, in the currency of the file. */
  cost: number | null;
  /** Nothing or 0, which Collectr writes when nobody typed a cost. */
  isCostMissing: boolean;
  date: string | null;
  /** Set when the date can be read in two ways and the file does not say which. */
  dateReadings: DateReadings | null;
  marketPrice: number | null;
  notes: string;
};

export type CollectrFile = {
  rows: CollectrRow[];
  /** The currency the file names, in the header or beside the costs. */
  currency: Currency | null;
  /** The day of the market prices, from "Market Price (As of 2025-12-29)". */
  pricesAsOf: string | null;
};

export type ReadResult = { ok: true; file: CollectrFile } | { ok: false; error: string };

const COLUMNS = {
  productName: { label: "Product Name", names: ["product name", "product"], required: true },
  set: { label: "Set", names: ["set", "set name"], required: true },
  quantity: { label: "Quantity", names: ["quantity", "qty"], required: true },
  cost: { label: "Average Cost Paid", names: ["average cost paid", "average cost"], required: true },
  portfolio: { label: "Portfolio Name", names: ["portfolio name", "portfolio"], required: false },
  category: { label: "Category", names: ["category"], required: false },
  cardNumber: { label: "Card Number", names: ["card number"], required: false },
  rarity: { label: "Rarity", names: ["rarity"], required: false },
  variance: { label: "Variance", names: ["variance", "variant"], required: false },
  grade: { label: "Grade", names: ["grade"], required: false },
  marketPrice: { label: "Market Price", names: ["market price"], required: false },
  date: { label: "Date Added", names: ["date added", "purchase date"], required: false },
  notes: { label: "Notes", names: ["notes"], required: false },
} as const;
type Column = keyof typeof COLUMNS;
const COLUMN_KEYS = Object.keys(COLUMNS) as Column[];

/** "Market Price (As of 2025-12-29)" is the column "market price". */
const headerName = (cell: string) => cell.replace(/\(.*?\)/g, "").replace(/\s+/g, " ").trim().toLowerCase();

function findColumns(header: string[]): Partial<Record<Column, number>> {
  const names = header.map(headerName);
  const found: Partial<Record<Column, number>> = {};
  for (const key of COLUMN_KEYS) {
    const at = names.findIndex((name) => (COLUMNS[key].names as readonly string[]).includes(name));
    if (at >= 0) found[key] = at;
  }
  return found;
}

const isBlank = (record: string[]) => record.every((field) => field.trim() === "");

/** The records, split at whichever separator makes the header readable. */
function split(text: string) {
  const read = (delimiter: string) => {
    const { rows: records, openQuoteRow } = readCsv(text, delimiter);
    return { records, openQuoteRow, delimiter, columns: findColumns(records.find((record) => !isBlank(record)) ?? []) };
  };
  const known = ({ columns }: ReturnType<typeof read>) => Object.keys(columns).length;
  let best = read(",");
  if (known(best) > 1) return best;
  for (const option of [read(";"), read("\t")]) if (known(option) > known(best)) best = option;
  return best;
}

const CAD_SIGN = /CAD|CA?\$/i;
const USD_SIGN = /USD|US\$/i;

/** The one currency these texts name, or null when they name none or both. */
function namedCurrency(texts: string[]): Currency | null {
  const cad = texts.some((text) => CAD_SIGN.test(text));
  const usd = texts.some((text) => USD_SIGN.test(text));
  return cad === usd ? null : cad ? "CAD" : "USD";
}

/** Digits and separators of an amount, without its currency sign and spaces. */
const bareNumber = (text: string) =>
  text
    .replace(/[\s\u00a0\u202f'’]/g, "")
    .replace(/^(?:US\$|CA?\$|USD\$?|CAD\$?|\$)|(?:US\$|CA?\$|USD|CAD|\$)$/gi, "");

/** What a number says about its own decimal sign: "352,07" and "1.234,5" have a comma. */
function decimalSign(bare: string): "," | "." | null {
  if (/^\d+,(?:\d{1,2}|\d{4,})$|^0,\d+$|\d\.\d{3},\d/.test(bare)) return ",";
  if (/^\d*\.(?:\d{1,2}|\d{4,})$|^0\.\d+$|\d,\d{3}\.\d/.test(bare)) return ".";
  return null; // "1,234" and "1.234" can be either
}

/** A plain amount, or null. `comma`: the file writes 352,07 for 352.07. */
function parseAmount(text: string, comma: boolean): number | null {
  const bare = bareNumber(text);
  const own = decimalSign(bare);
  const decimal = own ?? (comma ? "," : ".");
  // Now "1,234.56" and "1.234,56" are written the same way.
  const plain = decimal === "," ? bare.replace(/[.,]/g, (sign) => (sign === "," ? "." : ",")) : bare;
  if (!/^(?:\d+|[1-9]\d{0,2}(?:,\d{3})+)(?:\.\d+)?$|^\.\d+$/.test(plain)) return null;
  return Number(plain.replaceAll(",", ""));
}

function parseQuantity(text: string, comma: boolean): number | null {
  const bare = bareNumber(text);
  // In a file with decimal commas "1,500" is one and a half, or a thousand and a half.
  if (comma && /^\d{1,3}[.,]\d{3}$/.test(bare)) return null;
  const amount = parseAmount(text, comma);
  return isValidQuantity(amount) ? amount : null;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** YYYY-MM-DD for a day that something can have been bought on, or null. */
function dayKey(year: number, month: number, day: number): string | null {
  const fullYear = year >= 100 ? year : year + (year >= 90 ? 1900 : 2000);
  const key = `${fullYear}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  return isValidPastDate(key) ? key : null;
}

/** One day, two readings, or null when the text is no usable date. */
function parseDate(text: string): string | DateReadings | null {
  // "2025-06-08T14:00:00Z", "2025/06/08", "6/8/2025 0:00".
  const time = String.raw`(?:[T\s].*)?`;
  let match = new RegExp(`^(\\d{4})([-/.])(\\d{1,2})\\2(\\d{1,2})${time}$`).exec(text);
  if (match) return dayKey(Number(match[1]), Number(match[3]), Number(match[4]));

  match = new RegExp(`^(\\d{1,2})([-/.])(\\d{1,2})\\2(\\d{4}|\\d{2})${time}$`).exec(text);
  if (match) {
    const [first, second, year] = [Number(match[1]), Number(match[3]), Number(match[4])];
    const readings = { mdy: dayKey(year, first, second), dmy: dayKey(year, second, first) };
    return readings.mdy === readings.dmy ? readings.mdy : readings;
  }

  // "Jun 8, 2025", "8 June 2025", "8-Jun-25".
  match =
    /^([a-z]{3,9})\.?[\s-]+(\d{1,2})(?:st|nd|rd|th)?,?[\s-]+(\d{4}|\d{2})$/i.exec(text) ??
    /^(\d{1,2})(?:st|nd|rd|th)?[\s-]+([a-z]{3,9})\.?,?[\s-]+(\d{4}|\d{2})$/i.exec(text);
  if (!match) return null;
  const [name, day] = /^\d/.test(match[1]) ? [match[2], match[1]] : [match[1], match[2]];
  const month = MONTHS.indexOf(name.slice(0, 3).toLowerCase()) + 1;
  return month === 0 ? null : dayKey(Number(match[3]), month, Number(day));
}

/** The order the file's dates are in, when one of them is only possible in that order. */
function dateOrderOf(dates: ReturnType<typeof parseDate>[]): DateOrder | null {
  const readings = dates.filter((date): date is DateReadings => typeof date === "object" && date !== null);
  const mdy = readings.some((reading) => reading.dmy === null);
  const dmy = readings.some((reading) => reading.mdy === null);
  return mdy === dmy ? null : mdy ? "mdy" : "dmy";
}

/** Collectr writes "; ; ; ;" for empty notes. */
const cleanNotes = (text: string) => (/^[\s;,.|/-]*$/.test(text) ? "" : text);

/** "a, b and c". */
export const listOf = (labels: string[]) =>
  labels.length < 2 ? labels.join("") : `${labels.slice(0, -1).join(", ")} and ${labels.at(-1)}`;

export function readCollectrFile(text: string): ReadResult {
  const fail = (error: string): ReadResult => ({ ok: false, error });
  if (text.trim() === "") return fail("The file is empty. Export it from Collectr again.");

  const { records, openQuoteRow, columns, delimiter } = split(text);
  const missing = COLUMN_KEYS.filter((key) => COLUMNS[key].required && columns[key] === undefined);
  if (missing.length > 0) {
    const names = listOf(missing.map((key) => `"${COLUMNS[key].label}"`));
    return fail(
      `We can't read this file. Its first line must name the columns, and ${names} ${missing.length === 1 ? "is" : "are"} missing. Export your collection from Collectr again, as CSV.`
    );
  }

  if (openQuoteRow !== null) return fail(openQuoteText(openQuoteRow));

  const headerAt = records.findIndex((record) => !isBlank(record));
  const data = records
    .map((record, i) => ({ record, line: i + 1 }))
    .filter(({ record }, i) => i > headerAt && !isBlank(record));
  if (data.length === 0) return fail("The file has no rows below its first line. Export your collection again.");
  if (data.length > CSV_MAX_ROWS) {
    return fail(`Too many rows (${formatInteger(data.length)}). Maximum is ${formatInteger(CSV_MAX_ROWS)} rows.`);
  }

  const cell = (record: string[], column: Column, max = 500) =>
    (record[columns[column] ?? -1] ?? "").trim().slice(0, max);
  const amounts = data.flatMap(({ record }) => [cell(record, "cost"), cell(record, "marketPrice")]);
  const signs = amounts.map((amount) => decimalSign(bareNumber(amount)));
  const comma = signs.includes(",") ? !signs.includes(".") : delimiter === ";" && !signs.includes(".");
  const price = (raw: string) => {
    const amount = parseAmount(raw, comma);
    return isFiniteInRange(amount, PRICE_MIN, PRICE_MAX) ? amount : null;
  };
  const dates = data.map(({ record }) => parseDate(cell(record, "date")));
  const order = dateOrderOf(dates);

  const rows = data.map(({ record, line }, i): CollectrRow => {
    const date = dates[i];
    const readings = typeof date === "object" ? date : null;
    const isUnclear = order === null && readings !== null && readings.mdy !== null && readings.dmy !== null;
    const [quantityText, costText] = [cell(record, "quantity", 40), cell(record, "cost", 40)];
    const cost = price(costText);
    const rarity = cell(record, "rarity");
    return {
      line,
      portfolio: cell(record, "portfolio", 200),
      category: cell(record, "category", 200),
      set: cell(record, "set", 200),
      productName: cell(record, "productName"),
      variance: cell(record, "variance", 200),
      looksLikeCard:
        cell(record, "cardNumber") !== "" ||
        !/^(?:|none|n\/?a|-|sealed)$/i.test(rarity) ||
        !/^(?:|none|n\/?a|-|ungraded|raw)$/i.test(cell(record, "grade")),
      quantityText,
      costText,
      dateText: cell(record, "date", 40),
      quantity: parseQuantity(quantityText, comma),
      cost: cost === 0 ? null : cost,
      isCostMissing: costText === "" || cost === 0,
      date:
        typeof date === "string" ? date
        : readings === null || isUnclear ? null
        : order ? readings[order] : (readings.mdy ?? readings.dmy),
      dateReadings: isUnclear ? readings : null,
      marketPrice: price(cell(record, "marketPrice")),
      notes: cleanNotes(cell(record, "notes", 5000)),
    };
  });

  const header = records[headerAt];
  return {
    ok: true,
    file: {
      rows,
      currency:
        namedCurrency([header[columns.cost ?? -1] ?? ""]) ?? namedCurrency(rows.map(({ costText }) => costText)),
      pricesAsOf: /\d{4}-\d{2}-\d{2}/.exec(header[columns.marketPrice ?? -1] ?? "")?.[0] ?? null,
    },
  };
}
