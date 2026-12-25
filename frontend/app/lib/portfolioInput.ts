import {
  EARLIEST_PURCHASE_DATE,
  PRICE_MAX,
  PRICE_MIN,
  QUANTITY_MAX,
  QUANTITY_MIN,
  clampNotes,
  isValidPastDate,
  isValidPrice,
  isValidQuantity,
} from "./validation";
import { formatInteger } from "./format";
import { PORTFOLIO_FULL_MESSAGE, ROW_LIMIT_CODE } from "./rowLimits";
import { isCurrency } from "./currency";
import type { PurchasePriceInput } from "./purchaseCurrency";
import type { NewHoldingInput, UpdateHolding } from "../components/Portfolio/types";

/**
 * Parsing and limits for the /api/portfolio route bodies. Pure: imported by the
 * route handlers, the browser API client (lib/portfolioApi.ts) and tests.
 * Server-side date validation is UTC on purpose (see maxPurchaseDateKey).
 */

export const HOLDING_BODY_MAX_BYTES = 8 * 1024;
// 250 rows x (1000-char note, worst case ~6 bytes per char once JSON-escaped,
// plus ~250 bytes of fields) stays under 2 MiB; Vercel's limit is 4.5 MB.
export const IMPORT_MAX_ROWS_PER_REQUEST = 250;
export const IMPORT_BODY_MAX_BYTES = 2 * 1024 * 1024;

export type ImportRowResult = {
  index: number; // position in THIS request's rows array
  status: "imported" | "duplicate" | "error";
  error?: string;
};

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

export const QUANTITY_MESSAGE = `Quantity must be a whole number between ${QUANTITY_MIN} and ${formatInteger(QUANTITY_MAX)}`;
export const PRICE_MESSAGE = `Purchase price must be between ${PRICE_MIN} and ${formatInteger(PRICE_MAX)}`;
export const DATE_MESSAGE = `Purchase date must be between ${EARLIEST_PURCHASE_DATE.slice(0, 4)} and today`;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function fail<T>(error: string): Parsed<T> {
  return { ok: false, error };
}

/** A price in USD (purchase_price_usd) or, with purchase_currency "CAD", in purchase_price_native. */
function parsePurchasePrice(raw: Record<string, unknown>): Parsed<PurchasePriceInput> {
  const currency = raw.purchase_currency ?? "USD";
  if (!isCurrency(currency)) return fail("Invalid currency");
  const price = currency === "CAD" ? raw.purchase_price_native : raw.purchase_price_usd;
  if (!isValidPrice(price)) return fail(PRICE_MESSAGE);
  return {
    ok: true,
    value:
      currency === "CAD"
        ? { purchase_currency: currency, purchase_price_native: price }
        : { purchase_price_usd: price },
  };
}

export function parseNewHolding(raw: unknown): Parsed<NewHoldingInput> {
  if (!isRecord(raw)) return fail("Invalid body");
  const productId = raw.product_id;
  if (typeof productId !== "number" || !Number.isSafeInteger(productId) || productId <= 0) {
    return fail("Invalid product");
  }
  const quantity = raw.quantity;
  if (!isValidQuantity(quantity)) return fail(QUANTITY_MESSAGE);
  const price = parsePurchasePrice(raw);
  if (!price.ok) return price;
  const date = raw.purchase_date;
  if (!isValidPastDate(date)) return fail(DATE_MESSAGE);
  const notes = raw.notes;
  if (notes !== undefined && notes !== null && typeof notes !== "string") {
    return fail("Invalid notes");
  }
  const key = raw.client_idempotency_key;
  if (typeof key !== "string" || !UUID_RE.test(key)) return fail("Invalid idempotency key");
  return {
    ok: true,
    value: {
      product_id: productId,
      quantity,
      ...price.value,
      purchase_date: date,
      notes: clampNotes(notes ?? null),
      client_idempotency_key: key.toLowerCase(),
    },
  };
}

const PRICE_FIELDS = ["purchase_currency", "purchase_price_usd", "purchase_price_native"];

/**
 * Only the editable columns are copied out. Never pass a request body to
 * .update(): portfolio_id, product_id and client_idempotency_key must not be
 * client-writable through this route.
 */
export function parseHoldingUpdate(raw: unknown): Parsed<UpdateHolding> {
  if (!isRecord(raw)) return fail("Invalid body");
  let out: UpdateHolding = {};
  if ("quantity" in raw) {
    const q = raw.quantity;
    if (!isValidQuantity(q)) return fail(QUANTITY_MESSAGE);
    out.quantity = q;
  }
  if (PRICE_FIELDS.some((field) => field in raw)) {
    const price = parsePurchasePrice(raw);
    if (!price.ok) return price;
    // Always with its currency: the holding may have been in the other one.
    out = { ...out, purchase_currency: "USD", ...price.value };
  }
  if ("purchase_date" in raw) {
    const d = raw.purchase_date;
    if (!isValidPastDate(d)) return fail(DATE_MESSAGE);
    out.purchase_date = d;
  }
  if ("notes" in raw) {
    const n = raw.notes;
    if (n !== null && typeof n !== "string") return fail("Invalid notes");
    out.notes = clampNotes(n);
  }
  if (Object.keys(out).length === 0) return fail("Nothing to update");
  return { ok: true, value: out };
}

export function parseImportEnvelope(raw: unknown): Parsed<unknown[]> {
  if (!isRecord(raw) || !Array.isArray(raw.rows)) return fail("Invalid body");
  if (raw.rows.length === 0) return fail("No rows to import");
  if (raw.rows.length > IMPORT_MAX_ROWS_PER_REQUEST) {
    return fail(`At most ${IMPORT_MAX_ROWS_PER_REQUEST} rows per request`);
  }
  return { ok: true, value: raw.rows };
}

/** PostgREST does not know purchase_currency: migration 0051 is not applied yet. */
export const MISSING_COLUMN_CODE = "PGRST204";
export const CAD_NOT_READY_MESSAGE =
  "Prices in CAD cannot be saved yet. Try again in a few minutes, or enter the price in USD.";
/** Raised by apply_purchase_currency() (migration 0051) when exchange_rates is empty. */
export const NO_RATE_CODE = "PF001";
export const NO_RATE_MESSAGE =
  "We have no exchange rate, so a price in CAD cannot be saved now. Try again later, or enter the price in USD.";

/**
 * HTTP status and a safe message for a failed holdings write. Never echo the
 * PostgREST message: it can carry schema fragments (see lib/logger.ts).
 */
export function describeWriteError(code: string | null | undefined): {
  httpStatus: 400 | 500;
  message: string;
} {
  if (code === "23503") {
    return { httpStatus: 400, message: "That product no longer exists." };
  }
  if (code === ROW_LIMIT_CODE) {
    return { httpStatus: 400, message: PORTFOLIO_FULL_MESSAGE };
  }
  if (code === MISSING_COLUMN_CODE) {
    return { httpStatus: 400, message: CAD_NOT_READY_MESSAGE };
  }
  if (code === NO_RATE_CODE) {
    return { httpStatus: 400, message: NO_RATE_MESSAGE };
  }
  if (code === "23514" || code === "22007" || code === "22008" || code === "22P02" || code === "22003") {
    return {
      httpStatus: 400,
      message: "One of the values is out of range. Check the quantity, price and date.",
    };
  }
  return { httpStatus: 500, message: "Could not save the holding. Please try again." };
}

/** One year and a spare day: the longest fixed range of the chart. */
export const HISTORY_DAYS_MAX = 366;

/** The `days` query parameter: 1..HISTORY_DAYS_MAX, or "all" for everything since the first priced day. */
export function parseHistoryDays(raw: string | null): Parsed<number | "all"> {
  if (raw === "all") return { ok: true, value: raw };
  if (raw === null || !/^\d{1,4}$/.test(raw)) return fail("Invalid days");
  const days = Number(raw);
  if (days < 1 || days > HISTORY_DAYS_MAX) return fail("Invalid days");
  return { ok: true, value: days };
}
