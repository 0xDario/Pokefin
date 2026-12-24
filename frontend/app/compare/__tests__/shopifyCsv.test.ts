import { parseShopifyCsv } from "../shopifyCsv";

const HEADER = "Handle,Title,Variant SKU,Variant Price,Cost per item";

describe("parseShopifyCsv", () => {
  it("reports an empty file", () => {
    expect(parseShopifyCsv("")).toEqual({ products: {}, error: "CSV file is empty." });
  });

  it("requires Variant SKU and Variant Price", () => {
    const result = parseShopifyCsv("Handle,Title\nh,t");
    expect(result.products).toEqual({});
    expect(result.error).toMatch(/Variant SKU and Variant Price/);
  });

  it("parses rows, keeps quoted commas in titles and falls back to the sku for a missing title", () => {
    const csv = `${HEADER}\r\nbox,"Scarlet & Violet, 151 Booster Bundle",SV151-BB,59.99,41.50\r\netb,,PE-ETB,89.99,\r\n`;
    const { products, error } = parseShopifyCsv(csv);
    expect(error).toBeUndefined();
    expect(products["SV151-BB"]).toEqual({
      sku: "SV151-BB",
      title: "Scarlet & Violet, 151 Booster Bundle",
      handle: "box",
      shopifyPrice: 59.99,
      shopifyCost: 41.5,
    });
    expect(products["PE-ETB"]).toMatchObject({ title: "PE-ETB", shopifyCost: null });
  });

  it("skips rows without a sku or a numeric price; a repeated sku keeps the last row", () => {
    const csv = `${HEADER}\na,A,,10,5\nb,B,SKU-1,abc,5\nc,C,SKU-2,10,5\nd,D,SKU-2,12,5`;
    const { products } = parseShopifyCsv(csv);
    expect(Object.keys(products)).toEqual(["SKU-2"]);
    expect(products["SKU-2"].shopifyPrice).toBe(12);
  });

  it("reads headers with a byte order mark and padding", () => {
    // \uFEFF is the byte order mark; keep it as an escape in the source.
    const { products } = parseShopifyCsv("\uFEFF Handle , Variant SKU , Variant Price \nh, S1 , 5 ");
    expect(products.S1?.shopifyPrice).toBe(5);
  });
});
