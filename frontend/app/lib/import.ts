import type {
  CollectrCSVRow,
  ImportMatchResult,
  NewHoldingInput,
  ProductSearchResult,
} from "../components/Portfolio/types";
import { parseCsv } from "./csv";
import { getAllProducts } from "./portfolio";
import { importHoldingRows } from "./portfolioApi";
import {
  QUANTITY_MAX,
  QUANTITY_MIN,
  PRICE_MAX,
  PRICE_MIN,
  clampNotes,
  isFiniteInRange,
  maxPurchaseDateKey,
} from "./validation";

export const CSV_MAX_BYTES = 2 * 1024 * 1024; // 2 MiB
export const CSV_MAX_ROWS = 10_000;
/** The only Collectr portfolio the import reads; the dialog names it. */
export const COLLECTR_SEALED_PORTFOLIO = "Sealed Product";

function safeFloat(raw: string | undefined, min: number, max: number): number {
  if (raw === undefined) return 0;
  const n = parseFloat(raw);
  return isFiniteInRange(n, min, max) ? n : 0;
}

function safeInt(raw: string | undefined, min: number, max: number): number {
  if (raw === undefined) return 0;
  const n = parseInt(raw, 10);
  if (!Number.isInteger(n)) return 0;
  if (n < min || n > max) return 0;
  return n;
}

type SupportedProductType = {
  key: string;
  label: string;
  patterns: RegExp[];
  tokenGroups: string[][];
  excludeTokens?: string[];
};

const SUPPORTED_PRODUCT_TYPES: SupportedProductType[] = [
  {
    key: "booster_box",
    label: "Booster Boxes",
    patterns: [/\bEnhanced Booster Box(?:es)?\b/i, /\bBooster Box(?:es)?\b/i],
    tokenGroups: [["booster", "box"]],
  },
  {
    key: "booster_bundle",
    label: "Booster Bundles",
    patterns: [/\bBooster Bundle(?:s)?\b/i],
    tokenGroups: [["booster", "bundle"]],
  },
  {
    key: "elite_trainer_box",
    label: "Elite Trainer Boxes",
    patterns: [/\bElite Trainer Box(?:es)?\b/i, /\bETBs?\b/i],
    tokenGroups: [["elite", "trainer", "box"]],
  },
  {
    key: "ultra_premium_collection",
    label: "Ultra Premium Collections",
    patterns: [/\bUltra Premium Collection(?:s)?\b/i],
    tokenGroups: [
      ["ultra", "premium", "collection"],
      ["premium", "collection"],
    ],
  },
  {
    key: "premium_collection",
    label: "Premium Collections",
    patterns: [/\bSuper-Premium Collection(?:s)?\b/i, /\bPremium Collection(?:s)?\b/i],
    tokenGroups: [["premium", "collection"]],
  },
  {
    key: "poster_collection",
    label: "Poster Collections",
    patterns: [/\bPoster Collection(?:s)?\b/i],
    tokenGroups: [["poster", "collection"]],
  },
  {
    key: "tech_sticker_collection",
    label: "Tech Sticker Collections",
    patterns: [/\bTech Sticker Collection(?:s)?\b/i],
    tokenGroups: [["tech", "sticker", "collection"]],
  },
  {
    key: "collection",
    label: "Collections",
    patterns: [/\bCollection(?:s)?\b/i],
    tokenGroups: [["collection"]],
  },
  {
    key: "build_and_battle_box",
    label: "Build & Battle Boxes",
    patterns: [/\bBuild\s*&\s*Battle Box(?:es)?\b/i],
    tokenGroups: [["build", "battle", "box"]],
  },
  {
    key: "three_pack_blister",
    label: "3-Pack Blisters",
    patterns: [/\b3\s*-?\s*Pack Blister(?:s)?\b/i],
    tokenGroups: [
      ["3", "pack", "blister"],
      ["three", "pack", "blister"],
    ],
  },
  {
    key: "blister",
    label: "Blisters",
    patterns: [/\bBlister(?:s)?\b/i],
    tokenGroups: [["blister"]],
  },
  {
    key: "mini_tin",
    label: "Mini Tins",
    patterns: [/\bMini Tin(?:s)?\b/i],
    tokenGroups: [["mini", "tin"]],
  },
  {
    key: "tin",
    label: "Tins",
    patterns: [/\bTin(?:s)?\b/i],
    tokenGroups: [["tin"]],
    excludeTokens: ["mini"],
  },
  {
    key: "booster_pack",
    label: "Booster Packs",
    patterns: [/\bBooster Pack(?:s)?\b/i],
    tokenGroups: [["booster", "pack"]],
  },
];

/**
 * The records of a CSV, header included. RFC 4180 (lib/csv.ts): quoted commas,
 * "" escapes and a newline inside a quoted Notes field stay in one record
 * (F003). Blank lines are dropped, as the old line split did.
 */
function parseRecords(csvContent: string): string[][] {
  return parseCsv(csvContent).filter((fields) =>
    fields.some((field) => field.trim() !== "")
  );
}

/**
 * Data rows in a CSV, for checking a file against CSV_MAX_ROWS before the
 * import. Not the number of lines: a multi-line note is part of one row.
 */
export function countCsvRows(csvContent: string): number {
  return Math.max(0, parseRecords(csvContent).length - 1);
}

/**
 * Parse a Collectr CSV file content into structured rows.
 *
 * Numeric coercion uses safeFloat/safeInt which reject Infinity, NaN,
 * negative and out-of-range values — matching DB CHECK constraints.
 * The caller is expected to enforce CSV_MAX_BYTES before invoking
 * (see ImportHoldingsModal); we also enforce CSV_MAX_ROWS here,
 * counted in records after parsing, so an oversized server-side caller can't
 * bypass it.
 */
export function parseCollectrCSV(csvContent: string): CollectrCSVRow[] {
  const records = parseRecords(csvContent);
  if (records.length < 2) return [];

  // Skip the header row. The cap is applied after parsing, so a record with
  // a multi-line note counts once. CSV_MAX_BYTES (enforced by the modal)
  // already bounds the parse.
  const dataRecords = records.slice(1, CSV_MAX_ROWS + 1);
  const rows: CollectrCSVRow[] = [];

  for (const record of dataRecords) {
    // Per-field trim, as before: Collectr pads names ("Booster Box ,"),
    // import.test.ts asserts the trimmed name, and the matcher compares
    // portfolioName and category exactly.
    const values = record.map((field) => field.trim());
    if (values.length < 16) continue;

    const row: CollectrCSVRow = {
      portfolioName: (values[0] || "").slice(0, 200),
      category: (values[1] || "").slice(0, 200),
      set: (values[2] || "").slice(0, 200),
      productName: (values[3] || "").slice(0, 500),
      cardNumber: (values[4] || "").slice(0, 50),
      rarity: (values[5] || "").slice(0, 100),
      variance: (values[6] || "").slice(0, 200),
      grade: (values[7] || "").slice(0, 50),
      cardCondition: (values[8] || "").slice(0, 50),
      averageCostPaid: safeFloat(values[9], PRICE_MIN, PRICE_MAX),
      quantity: safeInt(values[10], 0, QUANTITY_MAX),
      marketPrice: safeFloat(values[11], PRICE_MIN, PRICE_MAX),
      priceOverride: safeFloat(values[12], PRICE_MIN, PRICE_MAX),
      watchlist: values[13]?.toLowerCase() === "true",
      dateAdded: (values[14] || "").slice(0, 32),
      notes: clampNotes(values[15]) ?? "",
    };

    rows.push(row);
  }

  return rows;
}

/**
 * Detect product type from Collectr product name
 */
function detectProductType(productName: string): SupportedProductType | null {
  for (const type of SUPPORTED_PRODUCT_TYPES) {
    if (type.patterns.some((pattern) => pattern.test(productName))) {
      return type;
    }
  }
  return null;
}

/**
 * Check if a product type is supported for import
 */
function isProductTypeSupported(productName: string): boolean {
  return detectProductType(productName) !== null;
}

/**
 * Normalize set name for matching (handle variations)
 */
function normalizeSetName(setName: string): string {
  return setName
    .toLowerCase()
    .replace(/&/g, "and")
    .replace(/[:\-–—]/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^sv\s*/, "") // Remove "SV: " prefix
    .trim();
}

function normalizeTypeText(value: string): string {
  return value
    .toLowerCase()
    .replace(/&/g, "and")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function tokenize(value: string): Set<string> {
  return new Set(normalizeTypeText(value).split(" ").filter(Boolean));
}

function matchesTokenGroups(
  tokens: Set<string>,
  tokenGroups: string[][],
  excludeTokens?: string[]
): boolean {
  if (excludeTokens && excludeTokens.some((token) => tokens.has(token))) {
    return false;
  }

  return tokenGroups.some((group) => group.every((token) => tokens.has(token)));
}

/**
 * Fetch all products that match supported types.
 *
 * Delegates to getAllProducts rather than issuing its own query: the two were
 * byte-identical selects returning the same type, and only that one had the
 * freshness guard applied — so an import match carried a raw, possibly
 * months-old products.usd_price while every other ProductSearchResult in the
 * app carried a guarded one. It rejects when the catalog cannot be read: with
 * an empty one, every row would be reported as "Set not found in database".
 */
async function fetchSupportedProducts(): Promise<ProductSearchResult[]> {
  const products = await getAllProducts();

  return products.filter((p) => {
    const typeText = p.product_types?.label || p.product_types?.name || "";
    if (!typeText) return false;
    const tokens = tokenize(typeText);
    return SUPPORTED_PRODUCT_TYPES.some((type) =>
      matchesTokenGroups(tokens, type.tokenGroups, type.excludeTokens)
    );
  });
}

/**
 * Match a Collectr CSV row to a product in the database
 */
export function matchProduct(
  csvRow: CollectrCSVRow,
  products: ProductSearchResult[]
): {
  product: ProductSearchResult | null;
  confidence: "exact" | "high" | "low" | "none";
  unmatchedReason?: string;
} {
  // Check if this is a supported product type
  if (!isProductTypeSupported(csvRow.productName)) {
    return { product: null, confidence: "none", unmatchedReason: "Unsupported product type" };
  }

  const detectedType = detectProductType(csvRow.productName);
  const normalizedSetName = normalizeSetName(csvRow.set);
  const detectedTokens = detectedType ? detectedType.tokenGroups : [];

  const setMatches = products.filter((p) => {
    const productSetName = normalizeSetName(p.sets?.name || "");
    return (
      productSetName === normalizedSetName ||
      productSetName.includes(normalizedSetName) ||
      normalizedSetName.includes(productSetName)
    );
  });

  if (setMatches.length === 0) {
    return {
      product: null,
      confidence: "none",
      unmatchedReason: "Set not found in database",
    };
  }

  // Find products matching the set and type
  const candidates = setMatches.filter((p) => {
    if (!detectedType) {
      return false;
    }

    const productTypeText = p.product_types?.label || p.product_types?.name || "";
    const typeTokens = tokenize(productTypeText);

    return matchesTokenGroups(typeTokens, detectedTokens, detectedType.excludeTokens);
  });

  if (candidates.length === 0) {
    return {
      product: null,
      confidence: "none",
      unmatchedReason: detectedType
        ? `No matching ${detectedType.label.toLowerCase()} for this set`
        : "Product type not found for set",
    };
  }

  // If only one candidate, use it
  if (candidates.length === 1) {
    return { product: candidates[0], confidence: "high" };
  }

  // Try to find exact match by variant or more specific matching
  const exactMatch = candidates.find((p) => {
    const productSetName = normalizeSetName(p.sets?.name || "");
    return productSetName === normalizedSetName;
  });

  if (exactMatch) {
    return { product: exactMatch, confidence: "exact" };
  }

  // Check for variant matches (e.g., Pokemon Center exclusive)
  const csvProductLower = csvRow.productName.toLowerCase();
  const variantMatch = candidates.find((p) => {
    const variant = (p.variant || "").toLowerCase();
    if (csvProductLower.includes("pokemon center") && variant.includes("pokemon center")) {
      return true;
    }
    if (csvProductLower.includes("exclusive") && variant.includes("exclusive")) {
      return true;
    }
    return false;
  });

  if (variantMatch) {
    return { product: variantMatch, confidence: "high" };
  }

  // Default to first candidate with low confidence
  return { product: candidates[0], confidence: "low" };
}

/**
 * Process Collectr CSV and match to products
 */
export async function processCollectrImport(
  csvContent: string
): Promise<ImportMatchResult[]> {
  const csvRows = parseCollectrCSV(csvContent);
  const products = await fetchSupportedProducts();
  const results: ImportMatchResult[] = [];

  for (const csvRow of csvRows) {
    // Skip non-Pokemon or non-sealed products
    if (csvRow.category !== "Pokemon" || csvRow.portfolioName !== COLLECTR_SEALED_PORTFOLIO) {
      continue;
    }

    const { product, confidence, unmatchedReason } = matchProduct(csvRow, products);

    results.push({
      csvRow,
      matchedProduct: product,
      matchConfidence: confidence,
      importStatus: "pending",
      unmatchedReason,
      idempotencyKey: crypto.randomUUID(),
    });
  }

  return results;
}

/**
 * Import the selected matches through POST /api/portfolio/import.
 *
 * Each row carries the idempotency key minted when the CSV was parsed, so a
 * retry of the same preview after a failure sends the same keys: rows that
 * already landed come back "duplicate" and count as imported instead of being
 * inserted twice (F033).
 *
 * Throws when a request fails as a whole (network, 401, 429, 5xx). The modal
 * then returns to the preview and the user retries with the same keys.
 */
export async function importHoldings(
  matches: ImportMatchResult[]
): Promise<ImportMatchResult[]> {
  const results: ImportMatchResult[] = [...matches];
  const rows: NewHoldingInput[] = [];
  const rowToMatch: number[] = [];

  matches.forEach((match, i) => {
    if (!match.matchedProduct || match.importStatus !== "pending") {
      results[i] = { ...match, importStatus: "skipped" };
      return;
    }
    const { quantity, averageCostPaid, dateAdded, notes } = match.csvRow;
    // Defense in depth: parsing coerces Infinity, NaN, negative and
    // out-of-range values to 0.
    if (!Number.isInteger(quantity) || quantity < QUANTITY_MIN || quantity > QUANTITY_MAX) {
      results[i] = { ...match, importStatus: "error", errorMessage: `Invalid quantity (${quantity})` };
      return;
    }
    if (!Number.isFinite(averageCostPaid) || averageCostPaid < PRICE_MIN || averageCostPaid > PRICE_MAX) {
      results[i] = { ...match, importStatus: "error", errorMessage: "Invalid price" };
      return;
    }
    rows.push({
      product_id: match.matchedProduct.id,
      quantity,
      purchase_price_usd: averageCostPaid,
      // Collectr exports YYYY-MM-DD. An empty date falls back to the latest
      // day both the viewer and the UTC DB CHECK accept (F060).
      purchase_date: dateAdded || maxPurchaseDateKey(),
      // Clamp AFTER adding the prefix: prefix plus a 1000-char note would
      // otherwise break portfolio_holdings_notes_len (migration 0008).
      notes: clampNotes(notes ? `Imported from Collectr. ${notes}` : "Imported from Collectr"),
      client_idempotency_key: match.idempotencyKey ?? crypto.randomUUID(),
    });
    rowToMatch.push(i);
  });

  if (rows.length === 0) return results;

  const rowResults = await importHoldingRows(rows);
  const answered = new Set<number>();
  for (const r of rowResults) {
    const i = rowToMatch[r.index];
    if (i === undefined) continue;
    answered.add(r.index);
    results[i] =
      r.status === "error"
        ? { ...matches[i], importStatus: "error", errorMessage: r.error ?? "Failed to add holding to portfolio" }
        : { ...matches[i], importStatus: "imported" };
  }
  rowToMatch.forEach((i, rowIndex) => {
    if (!answered.has(rowIndex)) {
      results[i] = { ...matches[i], importStatus: "error", errorMessage: "No result for this row" };
    }
  });
  return results;
}

/**
 * Calculate import summary from results
 */
export function calculateImportSummary(results: ImportMatchResult[]): {
  total: number;
  matched: number;
  unmatched: number;
  imported: number;
  skipped: number;
  errors: number;
} {
  return {
    total: results.length,
    matched: results.filter((r) => r.matchedProduct !== null).length,
    unmatched: results.filter((r) => r.matchedProduct === null).length,
    imported: results.filter((r) => r.importStatus === "imported").length,
    skipped: results.filter((r) => r.importStatus === "skipped").length,
    errors: results.filter((r) => r.importStatus === "error").length,
  };
}
