import type { ImportMatchResult } from "../../components/Portfolio/types";

jest.mock("../portfolio", () => ({ getAllProducts: jest.fn() }));
jest.mock("../portfolioApi", () => ({ importHoldingRows: jest.fn() }));

import { importHoldings, processCollectrImport } from "../import";
import { getAllProducts } from "../portfolio";
import { importHoldingRows } from "../portfolioApi";
import { maxPurchaseDateKey, NOTES_MAX_LEN } from "../validation";

const send = importHoldingRows as jest.Mock;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function match(n: number, csv: Partial<ImportMatchResult["csvRow"]> = {}, rest: Partial<ImportMatchResult> = {}) {
  return {
    csvRow: { quantity: 1, averageCostPaid: 10, dateAdded: "2025-06-08", notes: "", ...csv },
    matchedProduct: { id: 42, usd_price: null, image_url: null, variant: null, sets: null, product_types: null },
    matchConfidence: "exact",
    importStatus: "pending",
    idempotencyKey: `00000000-0000-4000-8000-00000000000${n}`,
    ...rest,
  } as ImportMatchResult;
}

beforeEach(() => {
  jest.clearAllMocks();
  (getAllProducts as jest.Mock).mockResolvedValue([]);
  send.mockImplementation(async (rows: unknown[]) => rows.map((_, index) => ({ index, status: "imported" })));
});

it("gives every parsed row its own key", async () => {
  const header =
    "Portfolio Name,Category,Set,Product Name,Card Number,Rarity,Variance,Grade,Card Condition,Average Cost Paid,Quantity,Market Price (As of 2025-12-29),Price Override,Watchlist,Date Added,Notes";
  const line = "Sealed Product,Pokemon,Some Set,Unsupported Thing,,,Normal,Ungraded,Near Mint,1,1,1,0,false,2025-06-08,";
  const keys = (await processCollectrImport([header, line, line].join("\n"))).map((m) => m.idempotencyKey);
  expect(keys).toHaveLength(2);
  for (const key of keys) expect(key).toMatch(UUID);
  expect(new Set(keys).size).toBe(2);
});

it("sends only importable rows and maps each answer back", async () => {
  send.mockResolvedValue([
    { index: 0, status: "duplicate" },
    { index: 1, status: "error", error: "Product no longer exists" },
  ]);
  const matches = [
    match(1, {}, { matchedProduct: null }),
    match(2),
    match(3, { quantity: 0 }),
    match(4),
    match(5, {}, { importStatus: "imported" }),
  ];
  const results = await importHoldings(matches);
  expect(results.map((r) => [r.importStatus, r.errorMessage])).toEqual([
    ["skipped", undefined],
    ["imported", undefined],
    ["error", "Invalid quantity (0)"],
    ["error", "Product no longer exists"],
    ["skipped", undefined],
  ]);
  const sent = send.mock.calls[0][0].map((r: { client_idempotency_key: string }) => r.client_idempotency_key);
  expect(sent).toEqual([matches[1].idempotencyKey, matches[3].idempotencyKey]);
});

it("sends the same keys when a failed import is retried", async () => {
  send.mockRejectedValueOnce(new Error("offline"));
  const matches = [match(1), match(2)];
  await expect(importHoldings(matches)).rejects.toThrow("offline");
  await importHoldings(matches);
  expect(send.mock.calls[1][0]).toEqual(send.mock.calls[0][0]);
});

it("fills an empty date and keeps notes within the limit", async () => {
  await importHoldings([match(1, { dateAdded: "", notes: "n".repeat(NOTES_MAX_LEN) })]);
  const [row] = send.mock.calls[0][0];
  expect(row.purchase_date).toBe(maxPurchaseDateKey());
  expect(row.notes).toHaveLength(NOTES_MAX_LEN);
  expect(row.notes).toMatch(/^Imported from Collectr\. n/);
});

it("flags a row the server did not answer", async () => {
  send.mockResolvedValue([]);
  const [result] = await importHoldings([match(1)]);
  expect(result).toMatchObject({ importStatus: "error", errorMessage: "No result for this row" });
});
