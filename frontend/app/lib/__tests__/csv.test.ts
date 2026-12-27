import { TextDecoder } from "node:util";
import { parseCsv, readCsv, whyNotCsv } from "../csv";

Object.assign(globalThis, { TextDecoder });

describe("parseCsv (RFC 4180)", () => {
  it("returns no rows for empty input", () => {
    expect(parseCsv("")).toEqual([]);
  });

  it("splits plain rows and fields", () => {
    expect(parseCsv("a,b,c\n1,2,3")).toEqual([
      ["a", "b", "c"],
      ["1", "2", "3"],
    ]);
  });

  it("does not add a row for a trailing newline", () => {
    expect(parseCsv("a,b\n1,2\n")).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
  });

  it("treats CRLF like LF", () => {
    expect(parseCsv("a,b\r\n1,2\r\n")).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
  });

  it("ends a record at a lone CR too, and at CRCRLF once", () => {
    // Excel's "CSV (Macintosh)" writes CR only.
    expect(parseCsv('a,b\r1,"x\ny"\r')).toEqual([
      ["a", "b"],
      ["1", "x\ny"],
    ]);
    expect(parseCsv("a,b\r\r\n1,2\r\r\n")).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
  });

  it("keeps a comma inside quotes in one field", () => {
    expect(parseCsv('a,"b,c",d')).toEqual([["a", "b,c", "d"]]);
  });

  it('unescapes "" inside a quoted field', () => {
    expect(parseCsv('"He said ""mint"", really",x')).toEqual([
      ['He said "mint", really', "x"],
    ]);
  });

  it("keeps a newline inside quotes in one field and one row", () => {
    expect(parseCsv('a,"line1\nline2",c\nd,e,f')).toEqual([
      ["a", "line1\nline2", "c"],
      ["d", "e", "f"],
    ]);
  });

  it("turns CRLF inside a quoted field into LF", () => {
    expect(parseCsv('"line1\r\nline2"')).toEqual([["line1\nline2"]]);
  });

  it("keeps a quote in the middle of an unquoted field literally", () => {
    // A bare inch mark in a note must not swallow the rest of the file.
    expect(parseCsv('12" display,x\nnext,row')).toEqual([
      ['12" display', "x"],
      ["next", "row"],
    ]);
  });

  it("keeps trailing empty fields", () => {
    expect(parseCsv("a,b,\n1,2,")).toEqual([
      ["a", "b", ""],
      ["1", "2", ""],
    ]);
  });

  it("strips a UTF-8 byte order mark", () => {
    // Write the BOM as the \uFEFF escape, never as a pasted invisible character.
    expect(parseCsv("\uFEFFHandle,Title\nh,t")[0]).toEqual(["Handle", "Title"]);
  });

  it("returns a blank line as a one-field row (callers filter it)", () => {
    expect(parseCsv("a\n\nb")).toEqual([["a"], [""], ["b"]]);
  });
});

describe("readCsv", () => {
  it("names the row in which a quotation began that is still open at the end", () => {
    expect(readCsv('a,b\n1,2\n3,"4\n5,6\n7,8')).toEqual({
      rows: [["a", "b"], ["1", "2"], ["3", "4\n5,6\n7,8"]],
      openQuoteRow: 3,
    });
    expect(readCsv('"').openQuoteRow).toBe(1);
    expect(readCsv('a,"b""').openQuoteRow).toBe(1);
  });

  it("says nothing about quotations that are closed, and about inch marks", () => {
    for (const text of ["", "a,b", 'a,"b"', 'a,"b\nc"\n', 'a,""', '12" display,x"\ny"']) {
      expect(readCsv(text).openQuoteRow).toBeNull();
    }
  });
});

describe("whyNotCsv", () => {
  const bytes = (text: string) => Uint8Array.from(text, (char) => char.charCodeAt(0));
  const ZIP = "PK\u0003\u0004\u0014\u0000";

  it.each([
    ["an .xlsx file", `${ZIP}[Content_Types].xml\u0000xl/workbook.xml`, /^This is an Excel workbook or another spreadsheet\..* save it as CSV/],
    ["an .xlsx file of another program", `${ZIP}docProps/app.xml\u0000xl/workbook.xml`, /^This is an Excel workbook/],
    ["an .xls file", "\u00d0\u00cf\u0011\u00e0\u00a1\u00b1", /^This is an Excel workbook/],
    ["an .ods file", `${ZIP}mimetypeapplication/vnd.oasis.opendocument.spreadsheet`, /another spreadsheet/],
    ["a .numbers file", `${ZIP}Index/Document.iwa`, /another spreadsheet/],
    ["a CSV file in a .zip file", `${ZIP}products_export.csv\u0001\u0002`, /^This is a \.zip file\. Open it and upload the CSV file inside\.$/],
    ["a PDF", "%PDF-1.7\n1 0 obj", /^This is not a CSV file\./],
    ["a picture", "\u0089PNG\r\n\u001a\n\u0000\u0000\u0000\rIHDR", /^This is not a CSV file\./],
  ])("says what to do with %s", (_what, content, advice) => {
    expect(whyNotCsv(bytes(content))).toMatch(advice);
  });

  it("lets every text through, also Excel's UTF-16", () => {
    for (const text of ["", "a,b\n1,2", "\u00ff\u00fea\u0000,\u0000b\u0000", "Pok\u00e9mon;1", "PK,xl/"]) {
      expect(whyNotCsv(bytes(text))).toBeNull();
    }
  });
});
