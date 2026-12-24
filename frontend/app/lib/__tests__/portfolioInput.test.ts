import {
  describeWriteError,
  parseHistoryDays,
  IMPORT_MAX_ROWS_PER_REQUEST,
  parseHoldingUpdate,
  parseImportEnvelope,
  parseNewHolding,
} from "../portfolioInput";
import { NOTES_MAX_LEN, utcDateKey } from "../validation";

const KEY = "0B7C8F2E-3A1D-4C5E-9F6A-7B8C9D0E1F2A";
const VALID = {
  product_id: 42,
  quantity: 2,
  purchase_price_usd: 100,
  purchase_date: "2026-01-15",
  notes: null,
  client_idempotency_key: KEY,
};

describe("parseNewHolding", () => {
  it("accepts a valid body and lowercases the key", () => {
    expect(parseNewHolding(VALID)).toEqual({
      ok: true,
      value: { ...VALID, client_idempotency_key: KEY.toLowerCase() },
    });
  });

  it.each([null, [], "x"])("rejects %p", (raw) => {
    expect(parseNewHolding(raw).ok).toBe(false);
  });

  it.each([
    { product_id: 0 },
    { product_id: 1.5 },
    { product_id: "42" },
    { quantity: 0 },
    { quantity: 100_001 },
    { quantity: 1.5 },
    { purchase_price_usd: -1 },
    { purchase_price_usd: NaN },
    { purchase_date: "2026-02-31" },
    { purchase_date: utcDateKey(new Date(Date.now() + 86_400_000)) },
    { notes: 5 },
    { client_idempotency_key: undefined },
  ])("rejects %p", (change) => {
    expect(parseNewHolding({ ...VALID, ...change }).ok).toBe(false);
  });

  it("clamps long notes", () => {
    const parsed = parseNewHolding({ ...VALID, notes: "n".repeat(NOTES_MAX_LEN + 500) });
    expect(parsed.ok && parsed.value.notes).toHaveLength(NOTES_MAX_LEN);
  });
});

describe("parseHoldingUpdate", () => {
  it("copies only editable fields", () => {
    expect(parseHoldingUpdate({ quantity: 3, portfolio_id: 9, id: 1 })).toEqual({ ok: true, value: { quantity: 3 } });
  });
  it("keeps an explicit null note and rejects an empty update", () => {
    expect(parseHoldingUpdate({ notes: null })).toEqual({ ok: true, value: { notes: null } });
    expect(parseHoldingUpdate({}).ok).toBe(false);
  });
});

it("parseImportEnvelope limits the batch", () => {
  for (const raw of [null, { rows: "x" }, { rows: [] }, { rows: Array(IMPORT_MAX_ROWS_PER_REQUEST + 1).fill({}) }]) {
    expect(parseImportEnvelope(raw).ok).toBe(false);
  }
  expect(parseImportEnvelope({ rows: [1] })).toEqual({ ok: true, value: [1] });
});

it("describeWriteError never leaks the database code", () => {
  for (const [code, status] of [["23503", 400], ["23514", 400], ["54000", 400], ["XX000", 500], [undefined, 500]] as const) {
    const { httpStatus, message } = describeWriteError(code);
    expect(httpStatus).toBe(status);
    if (code) expect(message).not.toContain(code);
  }
  expect(describeWriteError("54000").message).toBe(
    "Your portfolio is full. It can hold 1,000 holdings, so delete some before you add more."
  );
});

describe("parseHistoryDays", () => {
  it.each([["1", 1], ["30", 30], ["365", 365], ["366", 366]])("accepts %p", (raw, value) => {
    expect(parseHistoryDays(raw)).toEqual({ ok: true, value });
  });

  it.each([null, "", "0", "367", "-1", "7.5", "1e2", " 30", "99999"])("rejects %p", (raw) => {
    expect(parseHistoryDays(raw)).toEqual({ ok: false, error: "Invalid days" });
  });
});
