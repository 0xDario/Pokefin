import { formatInteger } from "./format";

/**
 * The one CSV parser for the app (Shopify export on /compare, Collectr
 * import on /portfolio). RFC 4180:
 *
 * - fields separated by commas (or by `delimiter`: spreadsheets set to French
 *   write semicolons), records by LF, CRLF or, from Excel's "CSV (Macintosh)",
 *   a lone CR;
 * - a field that STARTS with a double quote is quoted: commas, line breaks
 *   and "" (an escaped quote) inside it are data;
 * - a quote in the middle of an unquoted field is a literal character, so a
 *   stray inch mark (12" display) cannot swallow the rest of the file;
 * - CRLF inside a quoted field becomes LF; a leading UTF-8 BOM is dropped.
 *
 * `rows` has raw fields: no trimming, no header handling, and a blank line comes
 * back as [""]. Callers decide those (importFile.ts trims every field).
 * `openQuoteRow` is set when the text ends inside a quoted field: the number of
 * the row in which that began, the first one being 1. Everything after the quote
 * is then in that one field, so the file must not pass for a complete one.
 */
export function readCsv(text: string, delimiter = ","): { rows: string[][]; openQuoteRow: number | null } {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  // True until the current field has consumed a character.
  let atFieldStart = true;

  const endField = () => {
    row.push(field);
    field = "";
    atFieldStart = true;
  };

  const start = text.charCodeAt(0) === 0xfeff ? 1 : 0;

  for (let i = start; i < text.length; i += 1) {
    const char = text[i];

    if (inQuotes) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else if (!(char === "\r" && text[i + 1] === "\n")) {
        field += char;
      }
      continue;
    }

    if (char === '"' && atFieldStart) {
      inQuotes = true;
      atFieldStart = false;
      continue;
    }

    if (char === delimiter) {
      endField();
      continue;
    }

    // Part of a CRLF, or of the CRCRLF that some programs make of one.
    if (char === "\r" && /^\r?\n/.test(text.slice(i + 1, i + 3))) continue;

    if (char === "\n" || char === "\r") {
      endField();
      rows.push(row);
      row = [];
      continue;
    }

    field += char;
    atFieldStart = false;
  }

  if (!atFieldStart || field.length > 0 || row.length > 0) {
    endField();
    rows.push(row);
  }

  return { rows, openQuoteRow: inQuotes ? rows.length : null };
}

/** The rows alone. */
export const parseCsv = (text: string, delimiter?: string): string[][] => readCsv(text, delimiter).rows;

/** What both uploads say about such a file. */
export const openQuoteText = (row: number): string =>
  `Row ${formatInteger(row)} has a quotation mark (") that is never closed, so we can't read the file from there on. Correct that row or export the file again, then upload it.`;

/**
 * For the file pickers. Android goes by the type alone and knows .csv as
 * text/comma-separated-values, and mail apps report the others. What does not
 * match cannot be chosen there, so this list is wide and whyNotCsv() decides.
 */
export const CSV_ACCEPT =
  ".csv,.txt,text/csv,text/comma-separated-values,text/plain,application/csv,application/vnd.ms-excel,application/octet-stream";

const startsWith = (bytes: Uint8Array, start: readonly number[]) => start.every((byte, i) => bytes[i] === byte);
/** Names in a .zip file are readable text, also when what they name is compressed. */
const WORKBOOK_PARTS = /\[Content_Types\]\.xml|xl\/|opendocument\.spreadsheet|Index\/Document\.iwa/;

/** What to do with a file that is something else than text, or null when it can be a CSV file. */
export function whyNotCsv(bytes: Uint8Array): string | null {
  const isZip = startsWith(bytes, [0x50, 0x4b, 0x03, 0x04]);
  // An .xlsx file is a .zip file too. An old .xls file is not.
  if (
    startsWith(bytes, [0xd0, 0xcf, 0x11, 0xe0]) ||
    (isZip && WORKBOOK_PARTS.test(new TextDecoder("windows-1252").decode(bytes)))
  ) {
    return "This is an Excel workbook or another spreadsheet. Open it, save it as CSV and upload that file.";
  }
  if (isZip) return "This is a .zip file. Open it and upload the CSV file inside.";
  const isUtf16 = startsWith(bytes, [0xff, 0xfe]);
  if (startsWith(bytes, [0x25, 0x50, 0x44, 0x46]) || (!isUtf16 && bytes.includes(0))) {
    return "This is not a CSV file. If it is a spreadsheet, save it as CSV first, then upload that file.";
  }
  return null;
}
