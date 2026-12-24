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

  it("says so when the file is an Excel workbook", () => {
    expect(parseShopifyCsv("PK\u0003\u0004\u0014").error).toMatch(/Excel workbook.*save it as CSV/);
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
    const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("Pokémon", "utf16le")]);
    expect(decodeCsvBytes(Uint8Array.from(utf16))).toBe("Pokémon");
  });
});
