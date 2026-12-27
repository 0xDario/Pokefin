/** @jest-environment node */
import { decodeCsvBytes, parseAmount, parseShopifyCsv } from "../shopifyCsv";

const HEADER = "Handle,Title,Variant SKU,Variant Price,Cost per item";

describe("parseShopifyCsv", () => {
  it("reports an empty file, a file without the columns and a file without products", () => {
    expect(parseShopifyCsv("")).toEqual({ rows: [], pictureRows: 0, error: "CSV file is empty." });
    expect(parseShopifyCsv("Handle,Title\nh,t").error).toMatch(/^Missing required columns.*Variant Price/);
    expect(parseShopifyCsv("Handle,Variant Price\nh,5").error).toMatch(/Variant SKU or Title/);
    expect(parseShopifyCsv(`${HEADER}\n`).error).toMatch(/no products/);
  });

  it("refuses a file with an open quotation mark, and names its row", () => {
    const file = `${HEADER}\na,Alpha,A,1,\nb,"Beta,B,2,\nc,Gamma,C,3,`;
    expect(parseShopifyCsv(file)).toEqual({
      rows: [],
      pictureRows: 0,
      error: expect.stringMatching(/^Row 3 has a quotation mark \("\) that is never closed/),
    });
  });

  it("parses rows, keeps quoted commas in titles and falls back to the sku for a missing title", () => {
    const { rows, error } = parseShopifyCsv(
      `${HEADER}\r\nbox,"Scarlet & Violet, 151 Booster Bundle",SV151-BB,59.99,41.50\r\netb,,PE-ETB,89.99,\r\n`
    );
    expect(error).toBeUndefined();
    expect(rows).toEqual([
      { line: 2, key: "box\nsv151-bb\nscarlet & violet, 151 booster bundle", sku: "SV151-BB", title: "Scarlet & Violet, 151 Booster Bundle", shopifyPrice: 59.99, shopifyCost: 41.5 },
      { line: 3, key: "etb\npe-etb\npe-etb", sku: "PE-ETB", title: "PE-ETB", shopifyPrice: 89.99, shopifyCost: null },
    ]);
  });

  it("keeps every product row: no sku, an unreadable price, a repeated sku", () => {
    const { rows } = parseShopifyCsv(
      `${HEADER}\na,A,,10,5\nb,B,SKU-1,abc,five\n\nc,C,SKU-2,10,5\nd,D,SKU-2,12,5\ne,E,SKU-3,,5`
    );
    expect(rows.map((r) => [r.line, r.sku, r.shopifyPrice])).toEqual([
      [2, "", 10],
      [3, "SKU-1", null],
      [5, "SKU-2", 10],
      [6, "SKU-2", 12],
      [7, "SKU-3", null],
    ]);
    expect(rows[1]).toMatchObject({ unreadablePrice: "abc", unreadableCost: "five" });
    expect(rows[4].unreadablePrice).toBeUndefined();
  });

  it("gives rows that look alike a key each, which a corrected price does not change", () => {
    const keys = (body: string) => parseShopifyCsv(`${HEADER}\n${body}`).rows.map((row) => row.key);
    const before = keys("a,ETB,S,250,200\na,ETB,S,240,190\nb,Box,T,9,");
    expect(new Set(before).size).toBe(3);
    expect(keys("a,ETB,S,251,200\na,ETB,S,245,190\nb,Box,T,10,")).toEqual(before);
    // One of the two is gone, and nothing says which.
    const [alone, box] = keys("a,ETB,S,240,190\nb,Box,T,9,");
    expect(before).not.toContain(alone);
    expect(box).toBe(before[2]);
  });

  it("gives later variants the product's title with their option, and counts picture rows", () => {
    const { rows, pictureRows } = parseShopifyCsv(
      [
        "Handle,Title,Option1 Name,Option1 Value,Variant SKU,Variant Price,Image Src",
        "dri,Destined Rivals,Format,Booster Box,A,500,1.jpg",
        "dri,,,Booster Bundle,B,80,2.jpg",
        "dri,,,,,,3.jpg",
        "box,Surging Sparks Booster Box,Title,Default Title,C,300,4.jpg",
        "other,,,,D,5,",
      ].join("\n")
    );
    expect(rows.map((r) => r.title)).toEqual([
      "Destined Rivals (Booster Box)",
      "Destined Rivals (Booster Bundle)",
      "Surging Sparks Booster Box",
      "D",
    ]);
    expect(pictureRows).toBe(1);
  });

  it("finds a variant's title by its handle in a file that was sorted", () => {
    const lines = [
      "dri,Destined Rivals,Booster Box,A,500",
      "dri,,Booster Bundle,B,80",
      "jtg,Journey Together,Booster Box,C,300",
      "jtg,,ETB,D,70",
      ",,Tin,E,20",
      "jtg,Journey Together again,Sleeve,F,5",
    ];
    const read = (body: string[]) =>
      Object.fromEntries(
        parseShopifyCsv(["Handle,Title,Option1 Value,Variant SKU,Variant Price", ...body].join("\n")).rows.map(
          (row) => [row.sku, { title: row.title, key: row.key }]
        )
      );
    const exported = read(lines);
    expect(Object.values(exported).map(({ title }) => title)).toEqual([
      "Destined Rivals (Booster Box)",
      "Destined Rivals (Booster Bundle)",
      "Journey Together (Booster Box)",
      "Journey Together (ETB)",
      "E (Tin)",
      "Journey Together again (Sleeve)",
    ]);
    // The same keys, so the seller's choices stay with their rows.
    expect(read([lines[1], lines[3], lines[2], lines[4], lines[0], lines[5]])).toEqual(exported);
  });

  it("reads lines that end with a lone CR, whatever column is last", () => {
    for (const [header, row] of [["Title,Variant SKU,Variant Price", "Box,S1,5"], ["Title;Variant Price;Variant SKU", "Box;5;S1"]]) {
      const { rows, error } = parseShopifyCsv(`${header}\r${row}\r`);
      expect([error, rows]).toMatchObject([undefined, [{ line: 2, title: "Box", sku: "S1", shopifyPrice: 5 }]]);
    }
  });

  it("reads headers with a byte order mark, padding, other case and Shopify's newer names", () => {
    // \uFEFF is the byte order mark; keep it as an escape in the source.
    expect(parseShopifyCsv("\uFEFF Handle , Variant SKU , Variant Price \nh, S1 , 5 ").rows[0]).toMatchObject({
      sku: "S1",
      shopifyPrice: 5,
    });
    expect(
      parseShopifyCsv("Title,URL handle,SKU,Price,Cost per item,Option1 value\nBox,box,S1,5,3,").rows[0]
    ).toMatchObject({ title: "Box", sku: "S1", shopifyPrice: 5, shopifyCost: 3 });
  });

  it("reads files separated by semicolons or tabs, with decimal commas", () => {
    const semicolons = parseShopifyCsv(`${HEADER.replaceAll(",", ";")}\na;Box, sealed;S1;1 299,99;120,5`);
    expect(semicolons.rows[0]).toMatchObject({ title: "Box, sealed", shopifyPrice: 1299.99, shopifyCost: 120.5 });
    expect(parseShopifyCsv(`${HEADER.replaceAll(",", "\t")}\na\tBox\tS1\t64,12\t`).rows[0].shopifyPrice).toBe(64.12);
  });

  it("drops the apostrophe a spreadsheet puts before a numeric code", () => {
    expect(parseShopifyCsv(`${HEADER}\na,A,'00123,5,`).rows[0].sku).toBe("00123");
  });
});

describe("parseAmount", () => {
  it.each([
    ["1299.99", 1299.99],
    ["1,299.99", 1299.99],
    ["1,234,567.89", 1234567.89],
    ["1,299", 1299],
    ["$64.12", 64.12],
    ["C$ 1,100.00", 1100],
    ["CA$5", 5],
    ["CAD 5.50", 5.5],
    ["64,12", 64.12],
    ["1 299,99 $", 1299.99],
    ["1\u00a0299,99\u00a0$", 1299.99],
    ["1\u202f299,99", 1299.99],
    ["1.299,99", 1299.99],
    [".99", 0.99],
    ["0", 0],
  ])("reads %p", (raw, value) => {
    expect(parseAmount(raw)).toBe(value);
  });

  it.each(["", "abc", "-5", "US$64.12", "12.50 USD", "1,29,99", "1.299", "12 or 13", "5%"])(
    "does not guess at %p",
    (raw) => expect(parseAmount(raw)).toBeNull()
  );
});

describe("decodeCsvBytes", () => {
  it("reads UTF-8, Windows-1252 and UTF-16", () => {
    expect(decodeCsvBytes(new TextEncoder().encode("Pokémon"))).toBe("Pokémon");
    expect(decodeCsvBytes(Uint8Array.from(Buffer.from("Pokémon", "latin1")))).toBe("Pokémon");
    // "Pokémon" in Mac Roman, which comes with lone CRs. Windows ends lines with CRLF.
    const bytes = (text: string, e: number) => Uint8Array.from(Buffer.from(text, "latin1")).map((b) => (b === 1 ? e : b));
    expect(decodeCsvBytes(bytes("Title\rPok\x01mon\r", 0x8e))).toBe("Title\rPokémon\r");
    expect(decodeCsvBytes(bytes("Title\r\nPok\x01mon\r\n", 0xe9))).toBe("Title\r\nPokémon\r\n");
    expect(decodeCsvBytes(bytes("Title\r\r\nPok\x01mon\r\r\n", 0xe9))).toBe("Title\r\r\nPokémon\r\r\n");
    expect(decodeCsvBytes(bytes("Title\r\rPok\x01mon\r", 0x8e))).toBe("Title\r\rPokémon\r");
    const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("Pokémon", "utf16le")]);
    expect(decodeCsvBytes(Uint8Array.from(utf16))).toBe("Pokémon");
  });

  const TITLES = `${HEADER}\r\na,Pokémon Center ETB,A,1,\r\nb,POKÉMON Box,B,2,\r\nc,X,C,3,`;
  const utf8 = Buffer.from(TITLES, "utf8");
  const bom = Buffer.from([0xef, 0xbb, 0xbf]);
  const stray = Buffer.concat([utf8.subarray(0, -4), Buffer.from([0xc3]), utf8.subarray(-4)]);
  /** What Excel shows, and then saves, when it takes UTF-8 for an older encoding. */
  const shownBy = (encoding: string) => new TextDecoder(encoding).decode(utf8);
  it.each([
    ["as Shopify writes it", utf8],
    ["with one damaged letter elsewhere", stray],
    ["the same, with a byte order mark", Buffer.concat([bom, stray])],
    ["that Excel read as Windows-1252 and saved as UTF-8", Buffer.concat([bom, Buffer.from(shownBy("windows-1252"), "utf8")])],
    ["that Excel on a Mac read as Mac Roman and saved as UTF-8", Buffer.from(shownBy("macintosh"), "utf8")],
    ["that Excel saved as CSV with a new é typed into it", Buffer.concat([utf8, Buffer.from([0xe9])])],
    ["in real Windows-1252", Buffer.from(TITLES, "latin1")],
  ])("reads the titles of a file %s", (_, bytes) => {
    const { rows, error } = parseShopifyCsv(decodeCsvBytes(Uint8Array.from(bytes)));
    expect(error).toBeUndefined();
    expect(rows.slice(0, 2).map(({ title }) => title)).toEqual(["Pokémon Center ETB", "POKÉMON Box"]);
  });

  it("leaves the other letters of a real Windows-1252 file alone", () => {
    const text = "Boîte Élite ©, São Paulo, Ã, 5 ‰";
    const bytes = [...text].map((char) => (char === "‰" ? 0x89 : char.charCodeAt(0)));
    expect(decodeCsvBytes(Uint8Array.from(bytes))).toBe(text);
  });
});
