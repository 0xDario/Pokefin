import { parseCsv } from "../csv";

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
