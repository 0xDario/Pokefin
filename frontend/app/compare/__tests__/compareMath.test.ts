import {
  buildComparisonRows,
  calculateMargin,
  calculateProfit,
  createRowMatcher,
  filterComparisonRows,
  getPriceStatus,
  plainSuggestions,
  summarizeComparison,
  type ComparisonRow,
  type Picks,
} from "../compareMath";
import type { MarketProduct } from "../marketProducts";
import { parseShopifyCsv, type ShopifyRow } from "../shopifyCsv";
import { CATALOGUE } from "../testing/catalogue";

const TODAY = Date.UTC(2026, 8, 28);

let line = 1;
function shopify(sku: string, price: number | null, cost: number | null, title = sku): ShopifyRow {
  line += 1;
  return { line, key: `${line}`, sku, title, shopifyPrice: price, shopifyCost: cost };
}

function market(sku: string, usd_price: number | null, release_date: string | null = null): MarketProduct {
  return { id: ++line, sku, usd_price, sets: { name: `Set ${sku}`, release_date }, product_types: null };
}

const compare = (rows: ShopifyRow[], products: MarketProduct[], rate: number | null = 1.4, picks: Picks = {}) =>
  buildComparisonRows(createRowMatcher(products)(rows, picks), rate, TODAY);

describe("calculateProfit / calculateMargin", () => {
  it("profit is price minus cost, null when either is missing", () => {
    expect(calculateProfit(150, 100)).toBe(50);
    expect(calculateProfit(null, 100)).toBeNull();
    expect(calculateProfit(150, null)).toBeNull();
  });

  it("margin is profit over price as a percent, null at price 0", () => {
    expect(calculateMargin(200, 150)).toBe(25);
    expect(calculateMargin(100, 150)).toBe(-50);
    expect(calculateMargin(0, 10)).toBeNull();
    expect(calculateMargin(100, null)).toBeNull();
  });
});

describe("matching", () => {
  const match = (row: ShopifyRow, picks: Picks = {}) => compare([row], CATALOGUE, 1.4, picks)[0];

  it("matches by sku first, whatever the title and the case of the sku", () => {
    expect(match(shopify("pf-3", 700, 500, "My favourite box"))).toMatchObject({
      status: "compared",
      matchedBy: "SKU",
      productName: "Destined Rivals Booster Box",
      marketPriceUsd: 100,
    });
  });

  it("matches a shop's own sku, or none at all, by title", () => {
    for (const sku of ["BOX-002", ""]) {
      expect(match(shopify(sku, 700, 500, "Destined Rivals Booster Box"))).toMatchObject({
        status: "compared",
        matchedBy: "title",
        productName: "Destined Rivals Booster Box",
      });
    }
  });

  it("does not compare a guess: it asks, and shows no market figure", () => {
    expect(match(shopify("X", 700, 500, "Destined Rivals Booster Box damaged"))).toMatchObject({
      status: "check",
      productName: "Destined Rivals Booster Box",
      marketPriceUsd: null,
      marketPriceCad: null,
      differencePct: null,
      marketMargin: null,
    });
  });

  it.each([
    ["Destined Rivals Booster Box case of six", /case or several units/],
    ["Destined Rivals Booster Box + 9 Booster Packs", /names more than one product/],
    ["Destined Rivals Booster Pack", /title reads like Destined Rivals Booster Pack/],
    ["Japanese Destined Rivals Booster Box", /another language/],
    ["Destined Rivals ETB", /title reads like Destined Rivals Elite Trainer Box/],
    ["Obsidian Flames Booster Box", /reads like another product/],
  ])("asks when our sku sits on %p", (title, reason) => {
    expect(match(shopify("PF-3", 700, 500, title))).toMatchObject({ status: "check", reason: expect.stringMatching(reason) });
  });

  it("trusts the sku when the title only leaves something out", () => {
    expect(match(shopify("PF-12", 700, 500, "Paradox Rift ETB")).status).toBe("compared");
    expect(match(shopify("PF-18", 700, 500, "Sword & Shield Evolvng Skies Booster Box")).status).toBe("compared");
    expect(match(shopify("PF-34", 700, 500, "Sword & Shield Ultra-Premium Collection")).status).toBe("compared");
  });

  it("reads the number behind the series as the set's only when it is the whole number", () => {
    expect(match(shopify("PF-7", 700, 500, "Prismatic Evolutions Scarlet & Violet 8.5 ETB")).status).toBe("compared");
    expect(match(shopify("PF-7", 700, 500, "Prismatic Evolutions Scarlet & Violet 5 ETB")).status).toBe("check");
  });

  it.each([
    ["PF-3", "Destined Rivals Booster Box - Scarlet & Violet 10 boxes"],
    ["PF-3", "Destined Rivals Booster Box - Scarlet & Violet 10 Booster Boxes"],
    ["PF-3", "Destined Rivals Booster Box - SV 10 boxes"],
    ["PF-23", "Evolutions Booster Box - XY 12 boxes"],
  ])("does not let the sku %s hide the boxes counted in %p", (sku, title) => {
    expect(match(shopify(sku, 700, 500, title)).status).toBe("check");
  });

  it.each([
    ["PF-3", "Destined Rivals Scarlet & Violet 10 Booster Box"],
    ["PF-3", "Destined Rivals Booster Box - Scarlet & Violet 10 - Sealed"],
    ["PF-23", "XY 12 Evolutions Booster Boxes"],
  ])("trusts the sku %s on %p, where the number is the set's", (sku, title) => {
    expect(match(shopify(sku, 700, 500, title)).status).toBe("compared");
  });

  it("trusts the sku when the title counts the packs in the box or gives the set's code", () => {
    expect(match(shopify("PF-1", 170, 120, "Destined Rivals ETB with 9 Booster Packs")).status).toBe("compared");
    expect(match(shopify("PF-38", 700, 500, "Lost Thunder (LOT) Booster Box")).status).toBe("compared");
    expect(match(shopify("PF-1", 1650, 1200, "Destined Rivals ETB 10 Pack"))).toMatchObject({
      status: "check",
      reason: expect.stringMatching(/the title says "10 pack"/),
    });
  });

  it("compares each variant of a listing that names two products with its own product", () => {
    const { rows } = parseShopifyCsv(
      [
        "Handle,Title,Option1 Value,Variant SKU,Variant Price",
        "a,Destined Rivals ETB / Pokemon Center ETB,ETB,M-1,164.99",
        "a,,Pokemon Center ETB,M-2,499.99",
        "b,Destined Rivals Booster Box / Booster Bundle,Booster Box,M-3,499.99",
        "b,,Booster Bundle,M-4,89.99",
      ].join("\n")
    );
    expect(compare(rows, CATALOGUE).map(({ status, product }) => [status, product?.id])).toEqual([
      ["compared", 1], ["compared", 5], ["compared", 3], ["compared", 2],
    ]);
  });

  /** What happens to each option of a listing that carries one of our SKUs on every option. */
  const statusOfOptions = (sku: string, title: string, options: string[]) => {
    const lines = options.map((option) => `"${title}","${option}",${sku},99`);
    const { rows } = parseShopifyCsv(["Title,Option1 Value,Variant SKU,Variant Price", ...lines].join("\n"));
    return compare(rows, CATALOGUE).map((row, i) => [options[i], row.status, row.careful]);
  };

  it.each([
    ["PF-3", "Destined Rivals Booster Box"],
    ["PF-1", "Destined Rivals ETB"],
    ["PF-3", "Destined Rivals"],
  ])("asks when %s of %p sits on an option that is not one unit", (sku, title) => {
    const options = [
      "Pack", "Single Pack", "1 Pack", "Loose Pack", "Booster", "Bundle", "Case", "3 Packs", "2", "6", "x 2", "x2",
      "Qty 2", "Set of 2", "2 Units", "2 Boxes", "6 Boxes", "Two Boxes", "Box of 6", "English, 2",
      "Nine Boxes", "Seven Boxes", "Eleven", "2pcs", "2 pcs", "2boxes", "2 Displays", "3 Displays", "2 Sets", "Double",
      "Triple", "Duo", "Trio", "Twin", "Buy 2", "Buy 3", "2 for $500", "2 Sealed Boxes", "2 Factory Sealed Boxes",
      "Boxes: 4", "Units: 4", "Boxes (4)", "Qty: 9 units", "½ Box", "1/2 Box", "②", "×２", "日本語", "中文版",
    ];
    expect(statusOfOptions(sku, title, options)).toEqual(options.map((option) => [option, "check", true]));
  });

  it.each([
    ["PF-3", "Destined Rivals Booster Box", ["", "Box", "Sealed Box", "36", "36 Packs", "Box of 36", "36 packs, 10 cards per pack", "1", "2025", "Single", "1 Box", "Packs: 36", "2025-05-30", "Ships May 30, 2025"]],
    ["PF-3", "Destined Rivals", ["Box", "Booster Box", "36 Packs"]],
    ["PF-3", "Scarlet & Violet 10 Destined Rivals Booster Box", ["", "English"]],
    ["PF-3", "Destined Rivals Booster Box 25th Anniversary", [""]],
    ["PF-1", "Destined Rivals Elite Trainer Box", ["Box", "9 Packs", "9 Booster Packs, 65 Card Sleeves", "9 packs, 65 sleeves, 6 dice", "Regular"]],
    ["PF-1", "Destined Rivals", ["ETB", "Regular", "Non Pokemon Center"]],
    ["PF-5", "Destined Rivals", ["Pokemon Center", "Pokemon Center ETB"]],
    ["PF-46", "Evolving Skies ETB", ["", "Umbreon", "Leafeon, Umbreon", "Umbreon, dented", "Dented"]],
    ["PF-12", "Paradox Rift ETB", ["Dented", "Damaged Box", "Near Mint", "Minor shelf wear", "Opened", "No Shrink Wrap"]],
    ["PF-12", "Paradox Rift ETB", [
      "1 piece", "1 pc", "1pc", "Buy 1", "Qty 1", "1 unit", "1 item", "1 copy", "One Set", "Local Pickup", "In Store",
      "Online", "Sale", "Clearance", "Gift Wrapped", "Yes", "None", "N/A", "Sealed Product",
    ]],
    ["PF-45", "151 ex Box", ["Dented", "NM", "Slightly Damaged"]],
    ["PF-12", "Paradox Rift ETB Roaring Moon", ["", "dented"]],
    ["PF-34", "Lost Origin Ultra-Premium Collection", ["", "Charizard", "1 Box", "Default", "Regular", "Ships May 30, 2025"]],
    ["PF-2", "Destined Rivals Booster Bundle", ["6 Packs", "6", "Bundle"]],
    ["PF-4", "Destined Rivals Booster Pack", ["Pack", "Booster", "Single Pack", "10 cards"]],
    ["PF-11", "Prismatic Evolutions Binder Collection Box", [""]],
    ["PF-6", "Destined Rivals 3-Pack Blister Pack", [""]],
    ["PF-30", "Eevee Evolutions Premium Collection", [""]],
  ])("trusts %s on %p with a harmless option", (sku, title, options) => {
    expect(statusOfOptions(sku, title, options)).toEqual(options.map((option) => [option, "compared", false]));
  });

  // The SKU of one version, copied onto the others.
  it.each([
    ["PF-34", "Lost Origin Ultra-Premium Collection", ["Arceus", "Arceus VSTAR", "Pikachu"]],
    ["PF-46", "Evolving Skies ETB", ["Sylveon", "Glaceon, Sylveon"]],
    ["PF-12", "Paradox Rift ETB", ["Iron Valiant", "Valiant", "Walking Wake"]],
    ["PF-12", "Paradox Rift ETB Roaring Moon / Iron Valiant", ["Iron Valiant"]],
    ["PF-36", "Shrouded Fable Special Illustration Collection", ["Kingdra"]],
    ["PF-45", "151 ex Box", ["Alakazam"]],
    ["PF-1", "Destined Rivals", ["Pokemon Center", "Pokemon Center Exclusive", "PC"]],
    ["PF-5", "Destined Rivals", ["ETB", "Regular", "Non Pokemon Center"]],
    ["PF-4", "Destined Rivals Booster Pack", ["Packs: 10", "10 Packs", "Set"]],
    ["PF-6", "Destined Rivals 3-Pack Blister", ["3 Blisters"]],
    ["PF-3", "Destined Rivals Booster Box + Destined Rivals Booster Box", ["Destined Rivals", "Destined Rivals Booster Box"]],
    ["PF-17", "Scarlet & Violet / Destined Rivals Booster Box", ["Destined Rivals"]],
    ["PF-28", "Mega Evolution / Phantasmal Flames Booster Box", ["Mega Evolution"]],
  ])("asks when %s of %p sits on another version", (sku, title, options) => {
    expect(statusOfOptions(sku, title, options)).toEqual(options.map((option) => [option, "check", true]));
  });

  it("asks when our sku sits on a title that adds a second set", () => {
    expect(match(shopify("PF-27", 99, 50, "Mega Evolution + Phantasmal Flames Booster Bundle")).status).toBe("check");
  });

  it("leaves another version out of the suggestions one click accepts", () => {
    const titles = ["Pokemon 151 Alakazam ex Box", "Destined Rivals 3-Pack Blister Yanma", "Destined Rivals ETB dented"];
    const rows = compare(titles.map((title) => shopify("", 40, 20, title)), CATALOGUE);
    expect(plainSuggestions(rows).map((row) => row.title)).toEqual(["Destined Rivals ETB dented"]);
  });

  it("quotes the option that does not fit the sku", () => {
    const { rows } = parseShopifyCsv("Title,Option1 Value,Variant SKU,Variant Price\nDestined Rivals Booster Box,2 Boxes,PF-3,980");
    expect(compare(rows, CATALOGUE)[0].reason).toBe(
      'The SKU is ours for Destined Rivals Booster Box, but the title also says "2 Boxes".'
    );
  });

  it("does not read our own sku as a title", () => {
    const codes = ["SM-LOT-BB", "SV-SVI-ETB-KOR", "SV-DRI-BOX-2", "240137"];
    const products = codes.map((sku, i) => ({ ...CATALOGUE[i], sku }));
    const { rows } = parseShopifyCsv(["Variant SKU,Variant Price", ...codes.map((sku) => `${sku},10`)].join("\n"));
    expect(compare(rows, products).map(({ sku, status }) => [sku, status])).toEqual(
      codes.map((sku) => [sku, "compared"])
    );
    // The option beside it is still read, and so is a title that holds the code.
    const withOption = parseShopifyCsv("Option1 Value,Variant SKU,Variant Price\nCase,SM-LOT-BB,10\nBox,sm-lot-bb,10");
    expect(compare(withOption.rows, products).map(({ status }) => status)).toEqual(["check", "compared"]);
    expect(compare([shopify("SM-LOT-BB", 10, 5, "SM-LOT-BB Destined Rivals ETB")], products)[0].status).toBe("compared");
  });

  it("follows the seller's pick, and leaves a row out on request", () => {
    const row = shopify("X", 700, 500, "Paradox Rift ETB");
    expect(match(row).status).toBe("check");
    expect(match(row, { [row.key]: 13 })).toMatchObject({
      status: "compared",
      matchedBy: "you",
      productName: "Paradox Rift Elite Trainer Box (Iron Valiant)",
    });
    expect(match(row, { [row.key]: null })).toMatchObject({ status: "leftOut", product: null });
  });

  it("gives every row one status and a reason", () => {
    const unreadable = { ...shopify("PF-3", null, 5, "A box"), unreadablePrice: "US$5" };
    const rows = compare(
      [
        shopify("PF-3", 700, 500),
        shopify("PF-31", 700, 500),
        unreadable,
        shopify("PF-3", null, 5),
        shopify("Z", 10, 5, "Umbreon VMAX 215/203"),
      ],
      CATALOGUE
    );
    expect(rows.map((row) => row.status)).toEqual([
      "compared", "noMarketPrice", "noStorePrice", "noStorePrice", "unmatched",
    ]);
    expect(rows[0].reason).toBe("");
    expect(rows[1].reason).toMatch(/no current market price/);
    expect(rows[2].reason).toContain('"US$5"');
    expect(rows[3].reason).toBe("The file has no price for this row.");
    expect(rows[4].reason).toMatch(/does not name a sealed product/);
    // The store's own margin needs no market price.
    expect(rows[1].shopifyProfit).toBe(200);
  });

  it("compares each of two rows with the same sku", () => {
    const rows = compare([shopify("PF-3", 700, 500, "Box"), shopify("PF-3", 690, 500, "Open box")], CATALOGUE);
    expect(rows.map((row) => [row.status, row.shopifyPrice])).toEqual([["compared", 700], ["compared", 690]]);
  });
});

describe("buildComparisonRows", () => {
  it("joins on sku, converts the market price to CAD and derives every figure", () => {
    const rows = compare(
      [shopify("A", 150, 100)],
      [market("A", 100, "2026-09-18")]
    );
    expect(rows).toHaveLength(1);
    const [row] = rows;
    expect(row.marketPriceCad).toBeCloseTo(140, 10);
    expect(row.difference).toBeCloseTo(10, 10);
    expect(row.differencePct).toBeCloseTo((10 / 140) * 100, 10);
    expect(row.shopifyProfit).toBe(50);
    expect(row.shopifyMargin).toBeCloseTo((50 / 150) * 100, 10);
    expect(row.marketProfit).toBeCloseTo(40, 10);
    expect(row.marketMargin).toBeCloseTo((40 / 140) * 100, 10);
    // 10 whole UTC days since 2026-09-18.
    expect(row.marketProfitPerDay).toBeCloseTo(4, 10);
    expect(row.releaseDateMs).toBe(Date.UTC(2026, 8, 18));
  });

  it("keeps the CSV order", () => {
    const rows = compare(
      [shopify("Z", 10, 5), shopify("A", 10, 5)],
      [market("A", 5), market("Z", 5)]
    );
    expect(rows.map((row) => row.sku)).toEqual(["Z", "A"]);
  });

  it("has no profit per day without a release date or on release day", () => {
    const rows = compare(
      [shopify("A", 150, 100), shopify("B", 150, 100)],
      [market("A", 100, null), market("B", 100, "2026-09-28")]
    );
    expect(rows.map((row) => row.marketProfitPerDay)).toEqual([null, null]);
  });

  it("leaves cost-derived figures null when the cost is missing", () => {
    const [row] = compare(
      [shopify("A", 150, null)],
      [market("A", 100, "2026-01-01")]
    );
    expect(row.shopifyProfit).toBeNull();
    expect(row.shopifyMargin).toBeNull();
    expect(row.marketProfit).toBeNull();
    expect(row.marketProfitPerDay).toBeNull();
    expect(row.marketMargin).toBeNull();
    expect(row.difference).toBeCloseTo(10, 10);
  });

  it("compares with the market price as it is shown, to the cent", () => {
    // 118.64 x 1.4377 is 170.568728.
    const [row] = compare([shopify("A", 170.57, 100)], [market("A", 118.64)], 1.4377);
    expect(row).toMatchObject({ marketPriceCad: 170.57, difference: 0, differencePct: 0 });
    expect(row.marketProfit).toBeCloseTo(70.57, 10);
  });

  it("has no difference % when the market price is 0", () => {
    const [row] = compare([shopify("A", 10, 5)], [market("A", 0)]);
    expect(row.difference).toBe(10);
    expect(row.differencePct).toBeNull();
  });
});

describe("getPriceStatus", () => {
  const status = (price: number, marketPrice: number, threshold: number) => {
    const [row] = compare([shopify("A", price, null)], [market("A", marketPrice)], 1);
    return getPriceStatus(row, threshold);
  };

  it("judges the percentage as it is printed, and is inclusive at the threshold", () => {
    expect(status(95, 100, 5)).toBe("OK");
    expect(status(105, 100, 5)).toBe("OK");
    // Printed as 5.0%, and then as 5.1%.
    expect(status(1050.4, 1000, 5)).toBe("OK");
    expect(status(949.6, 1000, 5)).toBe("OK");
    expect(status(1050.6, 1000, 5)).toBe("Above");
    expect(status(949.4, 1000, 5)).toBe("Below");
    // C$92.19 plus 5%, to the cent, is 5.0005% more.
    expect(status(96.8, 92.19, 5)).toBe("OK");
    expect(status(1050.6, 1000, 5.05)).toBe("Above");
    expect(status(1050.4, 1000, 5.05)).toBe("OK");
  });

  it("counts every cent at a threshold of 0", () => {
    expect(status(1000, 1000, 0)).toBe("OK");
    expect(status(1000.004, 1000, 0)).toBe("OK");
    expect(status(1000.01, 1000, 0)).toBe("Above");
    expect(status(999.99, 1000, 0)).toBe("Below");
  });

  it("has no status without a market price", () => {
    expect(getPriceStatus({ difference: null, differencePct: null }, 5)).toBe("N/A");
    expect(status(10, 0, 5)).toBe("N/A");
  });
});

describe("summarizeComparison", () => {
  it("counts buckets and missing costs (missing cost counts even without a status)", () => {
    const base = compare(
      [shopify("below", 80, 50), shopify("above", 120, 50), shopify("ok", 101, null)],
      [market("below", 100), market("above", 100), market("ok", 100)],
      1
    );
    const noStatus: ComparisonRow = { ...base[0], sku: "none", differencePct: null, shopifyCost: null };
    expect(summarizeComparison([...base, noStatus], 5)).toEqual({
      total: 4,
      below: 1,
      above: 1,
      ok: 1,
      missingCost: 2,
    });
  });
});

describe("filterComparisonRows", () => {
  const rows = compare(
    [shopify("SV-151-BB", 10, 5, "Pokémon 151 Booster Bundle"), shopify("PE-ETB", 10, 5, "Prismatic ETB")],
    [market("SV-151-BB", 5), market("PE-ETB", 5)]
  );

  it("matches sku or title, case-insensitive, trimmed", () => {
    expect(filterComparisonRows(rows, "  prismatic ").map((r) => r.sku)).toEqual(["PE-ETB"]);
    expect(filterComparisonRows(rows, "sv-151").map((r) => r.sku)).toEqual(["SV-151-BB"]);
  });

  it("ignores accents and word order, and finds the matched product's name", () => {
    expect(filterComparisonRows(rows, "bundle pokemon").map((r) => r.sku)).toEqual(["SV-151-BB"]);
    expect(filterComparisonRows(rows, "set pe-etb").map((r) => r.sku)).toEqual(["PE-ETB"]);
  });

  it("returns the same array for a blank term", () => {
    expect(filterComparisonRows(rows, "   ")).toBe(rows);
  });
});
