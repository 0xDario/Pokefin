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
 * Returns raw fields: no trimming, no header handling, and a blank line comes
 * back as [""]. Callers decide those (import.ts trims every field).
 */
export function parseCsv(text: string, delimiter = ","): string[][] {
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

  return rows;
}
