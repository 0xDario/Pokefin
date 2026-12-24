// Mock supabase before importing
jest.mock("../supabase", () => ({
  supabase: {
    from: jest.fn(() => ({
      select: jest.fn(() => ({
        in: jest.fn(() => ({
          order: jest.fn(() => Promise.resolve({ data: [], error: null })),
        })),
        order: jest.fn(() => Promise.resolve({ data: [], error: null })),
      })),
    })),
  },
}));

import { CSV_MAX_ROWS, matchProduct, parseCollectrCSV, calculateImportSummary } from "../import";
import type { CollectrCSVRow, ImportMatchResult, ProductSearchResult } from "../../components/Portfolio/types";

describe("parseCollectrCSV", () => {
  it("should parse valid Collectr CSV content", () => {
    const csvContent = `Portfolio Name,Category,Set,Product Name,Card Number,Rarity,Variance,Grade,Card Condition,Average Cost Paid,Quantity,Market Price (As of 2025-12-29),Price Override,Watchlist,Date Added,Notes
Sealed Product,Pokemon,Destined Rivals,Destined Rivals Booster Box ,,,Normal,Ungraded,Near Mint,352.0680,10,538.64,0,false,2025-06-08,; ; ; ;
Sealed Product,Pokemon,Destined Rivals,Destined Rivals Elite Trainer Box ,,,Normal,Ungraded,Near Mint,137.8199,5,178.44,0,false,2025-06-08,; `;

    const rows = parseCollectrCSV(csvContent);

    expect(rows).toHaveLength(2);

    expect(rows[0].portfolioName).toBe("Sealed Product");
    expect(rows[0].category).toBe("Pokemon");
    expect(rows[0].set).toBe("Destined Rivals");
    expect(rows[0].productName).toBe("Destined Rivals Booster Box");
    expect(rows[0].averageCostPaid).toBe(352.068);
    expect(rows[0].quantity).toBe(10);
    expect(rows[0].marketPrice).toBe(538.64);
    expect(rows[0].dateAdded).toBe("2025-06-08");

    expect(rows[1].productName).toBe("Destined Rivals Elite Trainer Box");
    expect(rows[1].quantity).toBe(5);
  });

  it("should handle empty CSV content", () => {
    const rows = parseCollectrCSV("");
    expect(rows).toHaveLength(0);
  });

  it("should handle header-only CSV", () => {
    const csvContent = `Portfolio Name,Category,Set,Product Name,Card Number,Rarity,Variance,Grade,Card Condition,Average Cost Paid,Quantity,Market Price,Price Override,Watchlist,Date Added,Notes`;
    const rows = parseCollectrCSV(csvContent);
    expect(rows).toHaveLength(0);
  });

  it("should parse CSV with various product types", () => {
    const csvContent = `Portfolio Name,Category,Set,Product Name,Card Number,Rarity,Variance,Grade,Card Condition,Average Cost Paid,Quantity,Market Price,Price Override,Watchlist,Date Added,Notes
Sealed Product,Pokemon,Prismatic Evolutions,Prismatic Evolutions Booster Bundle ,,,Normal,Ungraded,Near Mint,75.77,5,79.29,0,false,2025-06-08,
Sealed Product,Pokemon,White Flare,White Flare Elite Trainer Box ,,,Normal,Ungraded,Near Mint,120.50,6,107.00,0,true,2025-07-18,`;

    const rows = parseCollectrCSV(csvContent);

    expect(rows).toHaveLength(2);
    expect(rows[0].productName).toBe("Prismatic Evolutions Booster Bundle");
    expect(rows[1].productName).toBe("White Flare Elite Trainer Box");
    expect(rows[1].watchlist).toBe(true);
  });
});

describe("calculateImportSummary", () => {
  it("should calculate summary correctly", () => {
    const mockResults: ImportMatchResult[] = [
      {
        csvRow: {
          portfolioName: "Sealed Product",
          category: "Pokemon",
          set: "Test Set",
          productName: "Test Booster Box",
          cardNumber: "",
          rarity: "",
          variance: "Normal",
          grade: "Ungraded",
          cardCondition: "Near Mint",
          averageCostPaid: 100,
          quantity: 5,
          marketPrice: 120,
          priceOverride: 0,
          watchlist: false,
          dateAdded: "2025-01-01",
          notes: "",
        },
        matchedProduct: {
          id: 1,
          usd_price: 120,
          image_url: null,
          variant: null,
          sets: { name: "Test Set", code: "TST" },
          product_types: { name: "booster_box", label: "Booster Box" },
        },
        matchConfidence: "high",
        importStatus: "imported",
      },
      {
        csvRow: {
          portfolioName: "Sealed Product",
          category: "Pokemon",
          set: "Test Set 2",
          productName: "Test Collection",
          cardNumber: "",
          rarity: "",
          variance: "Normal",
          grade: "Ungraded",
          cardCondition: "Near Mint",
          averageCostPaid: 50,
          quantity: 2,
          marketPrice: 60,
          priceOverride: 0,
          watchlist: false,
          dateAdded: "2025-01-02",
          notes: "",
        },
        matchedProduct: null,
        matchConfidence: "none",
        importStatus: "skipped",
      },
      {
        csvRow: {
          portfolioName: "Sealed Product",
          category: "Pokemon",
          set: "Test Set 3",
          productName: "Test ETB",
          cardNumber: "",
          rarity: "",
          variance: "Normal",
          grade: "Ungraded",
          cardCondition: "Near Mint",
          averageCostPaid: 80,
          quantity: 3,
          marketPrice: 90,
          priceOverride: 0,
          watchlist: false,
          dateAdded: "2025-01-03",
          notes: "",
        },
        matchedProduct: {
          id: 2,
          usd_price: 90,
          image_url: null,
          variant: null,
          sets: { name: "Test Set 3", code: "TS3" },
          product_types: { name: "elite_trainer_box", label: "Elite Trainer Box" },
        },
        matchConfidence: "exact",
        importStatus: "error",
        errorMessage: "Failed to add",
      },
    ];

    const summary = calculateImportSummary(mockResults);

    expect(summary.total).toBe(3);
    expect(summary.matched).toBe(2);
    expect(summary.unmatched).toBe(1);
    expect(summary.imported).toBe(1);
    expect(summary.skipped).toBe(1);
    expect(summary.errors).toBe(1);
  });

  it("should handle empty results", () => {
    const summary = calculateImportSummary([]);

    expect(summary.total).toBe(0);
    expect(summary.matched).toBe(0);
    expect(summary.unmatched).toBe(0);
    expect(summary.imported).toBe(0);
    expect(summary.skipped).toBe(0);
    expect(summary.errors).toBe(0);
  });
});

describe("matchProduct", () => {
  function row(set: string, productName: string): CollectrCSVRow {
    return {
      portfolioName: "Sealed Product", category: "Pokemon", set, productName,
      cardNumber: "", rarity: "", variance: "", grade: "", cardCondition: "",
      averageCostPaid: 100, quantity: 1, marketPrice: 0, priceOverride: 0,
      watchlist: false, dateAdded: "", notes: "",
    };
  }
  function product(id: number, setName: string, typeLabel: string, variant: string | null = null): ProductSearchResult {
    return {
      id, usd_price: 100, image_url: null, variant,
      sets: { name: setName, code: "X" },
      product_types: { name: typeLabel.toLowerCase().replace(/\W+/g, "_"), label: typeLabel },
    };
  }

  it("rejects unsupported product types", () => {
    expect(matchProduct(row("Surging Sparks", "Surging Sparks Card Sleeves"), [])).toEqual({
      product: null, confidence: "none", unmatchedReason: "Unsupported product type",
    });
  });

  it("reports an unknown set", () => {
    const r = matchProduct(row("Unknown Set", "Unknown Set Booster Box"), [product(1, "Surging Sparks", "Booster Box")]);
    expect(r).toMatchObject({ product: null, confidence: "none", unmatchedReason: "Set not found in database" });
  });

  it("reports a missing type within a known set", () => {
    const r = matchProduct(row("Surging Sparks", "Surging Sparks Elite Trainer Box"), [product(1, "Surging Sparks", "Booster Box")]);
    expect(r.unmatchedReason).toBe("No matching elite trainer boxes for this set");
  });

  it("matches a single candidate with high confidence, ignoring an SV: prefix", () => {
    const products = [product(1, "Surging Sparks", "Booster Box"), product(2, "Surging Sparks", "Elite Trainer Box")];
    expect(matchProduct(row("SV: Surging Sparks", "Surging Sparks Booster Box"), products)).toEqual({
      product: products[0], confidence: "high",
    });
  });

  it("prefers the exact set name among several candidates", () => {
    const products = [product(3, "Surging Sparks Extra", "Booster Box"), product(1, "Surging Sparks", "Booster Box")];
    expect(matchProduct(row("Surging Sparks", "Surging Sparks Booster Box"), products)).toEqual({
      product: products[1], confidence: "exact",
    });
  });

  it("uses the Pokemon Center hint to pick the variant", () => {
    const products = [
      product(10, "Prismatic Evolutions", "Elite Trainer Box"),
      product(11, "Prismatic Evolutions", "Elite Trainer Box", "Pokemon Center"),
    ];
    expect(
      matchProduct(row("Prismatic", "Prismatic Evolutions Pokemon Center Elite Trainer Box"), products)
    ).toEqual({ product: products[1], confidence: "high" });
    expect(matchProduct(row("Prismatic", "Prismatic Evolutions Elite Trainer Box"), products)).toEqual({
      product: products[0], confidence: "low",
    });
  });

  it("tells a tin from a mini tin", () => {
    const products = [product(20, "Paldean Fates", "Tin"), product(21, "Paldean Fates", "Mini Tin")];
    expect(matchProduct(row("Paldean Fates", "Paldean Fates Mini Tin"), products)).toEqual({
      product: products[1], confidence: "high",
    });
    expect(matchProduct(row("Paldean Fates", "Paldean Fates Tin"), products)).toEqual({
      product: products[0], confidence: "high",
    });
  });

  it("matches a 3-pack blister, not a single one", () => {
    const products = [product(30, "Stellar Crown", "3-Pack Blister"), product(31, "Stellar Crown", "Blister")];
    expect(matchProduct(row("Stellar Crown", "Stellar Crown 3 Pack Blister"), products)).toEqual({
      product: products[0], confidence: "high",
    });
  });
});

describe("parseCollectrCSV with RFC 4180 quoting (F003)", () => {
  const HEADER =
    "Portfolio Name,Category,Set,Product Name,Card Number,Rarity,Variance,Grade,Card Condition,Average Cost Paid,Quantity,Market Price,Price Override,Watchlist,Date Added,Notes";
  const row = (productName: string, notes: string) =>
    `Sealed Product,Pokemon,Surging Sparks,${productName},,,Normal,Ungraded,Near Mint,200,2,250,0,false,2025-06-08,${notes}`;

  it("keeps a multi-line quoted note in one row and does not lose the next row", () => {
    const csv = [
      HEADER,
      row("Surging Sparks Booster Box", '"Bought at the shop.\nSecond line"'),
      row("Surging Sparks Elite Trainer Box", ""),
    ].join("\n");
    const rows = parseCollectrCSV(csv);
    expect(rows).toHaveLength(2);
    expect(rows[0].notes).toBe("Bought at the shop.\nSecond line");
    expect(rows[0].averageCostPaid).toBe(200);
    expect(rows[0].quantity).toBe(2);
    expect(rows[1].productName).toBe("Surging Sparks Elite Trainer Box");
  });

  it('keeps quote characters written as ""', () => {
    const csv = [HEADER, row("Surging Sparks Booster Box", '"He said ""mint"", really"')].join("\n");
    expect(parseCollectrCSV(csv)[0].notes).toBe('He said "mint", really');
  });

  it("keeps a literal quote in an unquoted note", () => {
    const csv = [HEADER, row("Surging Sparks Booster Box", '12" shelf'), row("Surging Sparks Booster Bundle", "")].join("\n");
    const rows = parseCollectrCSV(csv);
    expect(rows).toHaveLength(2);
    expect(rows[0].notes).toBe('12" shelf');
  });

  it("reads CRLF files and still trims padded fields", () => {
    const csv = [HEADER, row("Surging Sparks Booster Box ", " padded ")].join("\r\n") + "\r\n";
    const rows = parseCollectrCSV(csv);
    expect(rows).toHaveLength(1);
    expect(rows[0].productName).toBe("Surging Sparks Booster Box");
    expect(rows[0].portfolioName).toBe("Sealed Product");
    expect(rows[0].notes).toBe("padded");
  });

  it("keeps a quoted comma inside the set name", () => {
    const csv = [
      HEADER,
      'Sealed Product,Pokemon,"Scarlet & Violet, 151",151 Booster Bundle,,,Normal,Ungraded,Near Mint,60,3,70,0,false,2025-06-09,',
    ].join("\n");
    const [parsed] = parseCollectrCSV(csv);
    expect(parsed.set).toBe("Scarlet & Violet, 151");
    expect(parsed.quantity).toBe(3);
  });

  it("skips blank lines", () => {
    const csv = [HEADER, "", row("Surging Sparks Booster Box", ""), "   ", ""].join("\n");
    expect(parseCollectrCSV(csv)).toHaveLength(1);
  });

  it("caps at CSV_MAX_ROWS records and counts a multi-line record once", () => {
    const lines = [HEADER, row("Box 0", '"first\nsecond"')];
    for (let i = 1; i <= CSV_MAX_ROWS; i += 1) lines.push(row(`Box ${i}`, ""));
    const rows = parseCollectrCSV(lines.join("\n"));
    expect(rows).toHaveLength(CSV_MAX_ROWS);
    expect(rows[CSV_MAX_ROWS - 1].productName).toBe(`Box ${CSV_MAX_ROWS - 1}`);
  });
});
