/**
 * Reads a Shopify product export. Pure, so every rule is
 * unit tested (compare/__tests__/shopifyCsv.test.ts).
 *
 * Nothing in the file is dropped without a trace: every product row comes back,
 * with `null` for what could not be read, and rows that only carry an extra
 * picture are counted.
 */
import { openQuoteText, parseCsv, readCsv } from "../lib/csv";

/** One variant of a shop's product, as written in the file. */
export type ShopifyRow = {
  /** Row number as a spreadsheet shows it (the header is row 1). Unique. */
  line: number;
  /**
   * The same row in a corrected file, whatever its price says. Rows that look
   * alike are told apart by their order, as long as their number is unchanged.
   */
  key: string;
  sku: string;
  /** Title plus option values: "Destined Rivals (Booster Box)". */
  title: string;
  shopifyPrice: number | null;
  shopifyCost: number | null;
  /** What the price or cost cell said when it could not be read. */
  unreadablePrice?: string;
  unreadableCost?: string;
};

export type ParsedShopifyCsv = {
  rows: ShopifyRow[];
  /** Rows with only a picture: Shopify writes one per extra product photo. */
  pictureRows: number;
  /** Shown to the visitor as written. */
  error?: string;
};

/** Larger than Shopify's own limit for a product file (15 MB). */
export const MAX_FILE_BYTES = 20 * 1024 * 1024;

// Header names, current and older Shopify exports. Compared in lower case.
const COLUMNS = {
  sku: ["variant sku", "sku"],
  title: ["title"],
  price: ["variant price", "price"],
  cost: ["cost per item", "variant cost"],
  handle: ["handle", "url handle"],
  option1: ["option1 value"],
  option2: ["option2 value"],
  option3: ["option3 value"],
} as const;
type Column = keyof typeof COLUMNS;

const DELIMITERS = [",", ";", "\t"];
const [LF, CR] = [10, 13];

/**
 * A money cell as a number, or null. Reads "1,299.99", "$64.12", "CA$1 299.00"
 * and, as French spreadsheets write it, "1 299,99 $". A value that is not
 * clearly one amount in Canadian dollars is not guessed at.
 */
export function parseAmount(raw: string): number | null {
  const text = raw
    .replace(/[\s\u00a0\u202f'’]+/g, " ")
    .replace(/^ ?(?:CAD|CA|C)? ?\$? ?| ?\$? ?(?:CAD)? ?$/gi, "");
  let digits: string | null = null;
  // "1.299" is a thousand in some countries. Shopify writes two decimals.
  if (/^[1-9]\d{0,2}\.\d{3}$/.test(text)) return null;
  if (/^\d*\.?\d+$|^\d+\.$/.test(text)) digits = text;
  else if (/^[1-9]\d{0,2}([, ])\d{3}(?:\1\d{3})*(?:\.\d+)?$/.test(text)) digits = text.replace(/[, ]/g, "");
  // A decimal comma has one or two digits after it: "1,299" is a thousand.
  else if (/^\d+,\d{1,2}$/.test(text)) digits = text.replace(",", ".");
  else if (/^[1-9]\d{0,2}([. ])\d{3}(?:\1\d{3})*,\d{1,2}$/.test(text)) {
    digits = text.replace(/[. ]/g, "").replace(",", ".");
  }
  const value = digits === null ? Number.NaN : Number(digits);
  return Number.isFinite(value) ? value : null;
}

function findColumns(header: string[]): Partial<Record<Column, number>> {
  const names = header.map((name) => name.trim().toLowerCase());
  const found: Partial<Record<Column, number>> = {};
  for (const [column, aliases] of Object.entries(COLUMNS) as [Column, readonly string[]][]) {
    const index = aliases.map((alias) => names.indexOf(alias)).find((i) => i >= 0);
    if (index !== undefined) found[column] = index;
  }
  return found;
}

/** The delimiter that makes the most sense of the header line. */
function detectDelimiter(text: string): string {
  const header = text.slice(0, 20_000).split(/[\r\n]/, 1)[0];
  const score = (delimiter: string) =>
    Object.keys(findColumns(parseCsv(header, delimiter)[0] ?? [])).length;
  return DELIMITERS.reduce((best, next) => (score(next) > score(best) ? next : best));
}

/**
 * "2 of 3" on the keys of rows that share one, so a decision about one never
 * touches the others. With the total in it, removing one of them from the file
 * forgets their decisions instead of moving them to the wrong row.
 */
function numberLookalikes(rows: ShopifyRow[]): void {
  const groups = new Map<string, ShopifyRow[]>();
  for (const row of rows) {
    const group = groups.get(row.key);
    if (group) group.push(row);
    else groups.set(row.key, [row]);
  }
  for (const group of groups.values()) {
    if (group.length === 1) continue;
    group.forEach((row, i) => {
      row.key += `\n${i + 1} of ${group.length}`;
    });
  }
}

/** Every product row of a Shopify export, in file order. */
export function parseShopifyCsv(text: string): ParsedShopifyCsv {
  const fail = (error: string): ParsedShopifyCsv => ({ rows: [], pictureRows: 0, error });
  if (text.trim() === "") return fail("CSV file is empty.");

  const { rows: records, openQuoteRow } = readCsv(text, detectDelimiter(text));
  const columns = findColumns(records[0]);
  if (columns.price === undefined || (columns.sku === undefined && columns.title === undefined)) {
    return fail(
      "Missing required columns. The file needs Variant Price, and Variant SKU or Title. In Shopify, open Products and choose Export."
    );
  }
  if (openQuoteRow !== null) return fail(openQuoteText(openQuoteRow));

  const rows: ShopifyRow[] = [];
  let pictureRows = 0;
  const read = (record: string[], column: Column) => (record[columns[column] ?? -1] ?? "").trim();
  // Shopify writes the title on a product's first row only, and in a file that
  // was sorted that row can be anywhere. The handle says which product a row is of.
  const titles = new Map<string, string>();
  for (const record of records.slice(1)) {
    const [handle, title] = [read(record, "handle"), read(record, "title")];
    if (handle && title && !titles.has(handle)) titles.set(handle, title);
  }

  records.slice(1).forEach((record, index) => {
    const cell = (column: Column) => read(record, column);
    if (record.every((field) => field.trim() === "")) return;

    const handle = cell("handle");
    const ownTitle = cell("title");

    // A leading apostrophe is how spreadsheets mark a code as text.
    const sku = cell("sku").replace(/^'/, "");
    const options = [cell("option1"), cell("option2"), cell("option3")].filter(
      (value) => value !== "" && value !== "Default Title"
    );
    const rawPrice = cell("price");
    const rawCost = cell("cost");
    if (!ownTitle && !sku && !rawPrice && options.length === 0) {
      pictureRows += 1;
      return;
    }

    const price = parseAmount(rawPrice);
    const cost = parseAmount(rawCost);
    const name = ownTitle || titles.get(handle) || sku || handle;
    const title = options.length > 0 ? `${name} (${options.join(", ")})` : name;
    rows.push({
      line: index + 2,
      key: `${handle}\n${sku}\n${title}`.toLowerCase(),
      sku,
      title,
      shopifyPrice: price,
      shopifyCost: cost,
      ...(price === null && rawPrice ? { unreadablePrice: rawPrice } : {}),
      ...(cost === null && rawCost ? { unreadableCost: rawCost } : {}),
    });
  });

  if (rows.length === 0) return fail("The file has the right columns but no products in it.");
  numberLookalikes(rows);
  return { rows, pictureRows };
}

/**
 * The text of an uploaded file. Excel opens Shopify's UTF-8 as if it were an
 * older encoding, and saves what it then shows: "PokÃ©mon", or "Pok√©mon" on a
 * Mac. The same happens here when a single byte of a file is damaged. The
 * matching goes by the é, so that letter is put back.
 */
export const decodeCsvBytes = (bytes: Uint8Array): string =>
  decode(bytes).replace(/[Ã√]©/g, "é").replace(/Ã‰|√â/g, "É");

/**
 * Shopify writes UTF-8; Excel's "CSV" option writes Windows-1252, its "CSV
 * (Macintosh)" Mac Roman with a lone CR at the end of a line, and its "Unicode
 * Text" UTF-16.
 */
function decode(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    // The byte order mark of UTF-8, so only the damaged letter is lost.
    if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return new TextDecoder("utf-8").decode(bytes);
    const lineEnd = bytes.findIndex((byte) => byte === CR || byte === LF);
    let next = lineEnd;
    while (bytes[next] === CR) next += 1;
    // Some programs make CRCRLF of a CRLF. Only a CR without any LF is a Mac's.
    const isMac = next > lineEnd && bytes[next] !== LF;
    return new TextDecoder(isMac ? "macintosh" : "windows-1252").decode(bytes);
  }
}
