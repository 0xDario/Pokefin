import type {
  HoldingWithProduct,
  NewHoldingInput,
  Portfolio,
  PortfolioHistoryPoint,
  UpdateHolding,
} from "../components/Portfolio/types";
import { IMPORT_MAX_ROWS_PER_REQUEST, type ImportRowResult } from "./portfolioInput";

/**
 * Browser-side client for the /api/portfolio route handlers.
 *
 * portfolios, portfolio_holdings and portfolio_lots are readable only by the
 * authenticated role (RLS plus migration 0013). The browser Supabase client in
 * lib/supabase.ts is always anonymous, because the session lives in an
 * HttpOnly cookie it cannot read, so every user-table read and write goes
 * through these same-origin routes, which build a cookie-backed server client.
 * Reference data (products, sets, price history, market RPCs) stays on the
 * anonymous client in lib/portfolio.ts.
 */

const JSON_HEADERS = {
  "Content-Type": "application/json",
  "x-pokefin-request": "1",
} as const;

const NETWORK_ERROR = "Network error. Check your connection and try again.";

export class PortfolioApiError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "PortfolioApiError";
    this.status = status;
  }
}

export type PortfolioPayload = { portfolio: Portfolio; holdings: HoldingWithProduct[] };

export type AddHoldingResult =
  | { status: "inserted" | "duplicate"; holding: HoldingWithProduct }
  | { status: "error"; message: string };

export type UpdateHoldingResult =
  | { ok: true; holding: HoldingWithProduct }
  | { ok: false; message: string };

async function readErrorMessage(res: Response, fallback: string): Promise<string> {
  if (res.status === 401) return "Your session has expired. Please sign in again.";
  if (res.status === 429) return "Too many requests. Please wait a minute and try again.";
  try {
    const body: unknown = await res.json();
    if (body && typeof body === "object" && typeof (body as { error?: unknown }).error === "string") {
      return (body as { error: string }).error;
    }
  } catch {
    // Not JSON: use the fallback.
  }
  return fallback;
}

/** Throws PortfolioApiError on any non-2xx, and the fetch error on network failure or abort. */
export async function fetchPortfolio(signal?: AbortSignal): Promise<PortfolioPayload> {
  const res = await fetch("/api/portfolio", {
    method: "GET",
    headers: { "x-pokefin-request": "1" },
    credentials: "same-origin",
    cache: "no-store",
    signal,
  });
  if (!res.ok) {
    throw new PortfolioApiError(await readErrorMessage(res, "Failed to load portfolio"), res.status);
  }
  return (await res.json()) as PortfolioPayload;
}

/**
 * The caller's portfolio value history from GET /api/portfolio/history.
 * Throws PortfolioApiError on any non-2xx (501 = RPC not deployed; the caller
 * in lib/portfolio.ts falls back on that one), and the fetch error on network
 * failure or abort.
 */
export async function fetchPortfolioHistory(
  days: number,
  signal?: AbortSignal
): Promise<PortfolioHistoryPoint[]> {
  const res = await fetch(`/api/portfolio/history?days=${encodeURIComponent(String(days))}`, {
    method: "GET",
    headers: { "x-pokefin-request": "1" },
    credentials: "same-origin",
    cache: "no-store",
    signal,
  });
  if (!res.ok) {
    throw new PortfolioApiError(
      await readErrorMessage(res, "Failed to load portfolio history"),
      res.status
    );
  }
  const body = (await res.json()) as { points?: PortfolioHistoryPoint[] };
  return Array.isArray(body.points) ? body.points : [];
}

/**
 * "duplicate" is a success: an earlier attempt with the same key already
 * landed. Only "error" means nothing was saved.
 */
export async function addHolding(input: NewHoldingInput): Promise<AddHoldingResult> {
  try {
    const res = await fetch("/api/portfolio/holdings", {
      method: "POST",
      headers: JSON_HEADERS,
      credentials: "same-origin",
      body: JSON.stringify(input),
    });
    if (!res.ok) {
      return {
        status: "error",
        message: await readErrorMessage(res, "Failed to add holding. Please try again."),
      };
    }
    const body = (await res.json()) as { status: "inserted" | "duplicate"; holding: HoldingWithProduct };
    return { status: body.status, holding: body.holding };
  } catch {
    return { status: "error", message: NETWORK_ERROR };
  }
}

export async function updateHolding(
  holdingId: number,
  updates: UpdateHolding
): Promise<UpdateHoldingResult> {
  try {
    const res = await fetch(`/api/portfolio/holdings/${holdingId}`, {
      method: "PATCH",
      headers: JSON_HEADERS,
      credentials: "same-origin",
      body: JSON.stringify(updates),
    });
    if (!res.ok) {
      return {
        ok: false,
        message: await readErrorMessage(res, "Failed to update holding. Please try again."),
      };
    }
    const body = (await res.json()) as { holding: HoldingWithProduct };
    return { ok: true, holding: body.holding };
  } catch {
    return { ok: false, message: NETWORK_ERROR };
  }
}

export async function deleteHolding(holdingId: number): Promise<boolean> {
  try {
    const res = await fetch(`/api/portfolio/holdings/${holdingId}`, {
      method: "DELETE",
      headers: JSON_HEADERS,
      credentials: "same-origin",
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Sends rows in chunks of IMPORT_MAX_ROWS_PER_REQUEST, sequentially, and
 * returns one result per input row with `index` re-based onto `rows`. Throws
 * PortfolioApiError when a chunk fails as a whole; rows from earlier chunks
 * are already saved, and a retry with the same keys reports them "duplicate".
 */
export async function importHoldingRows(rows: NewHoldingInput[]): Promise<ImportRowResult[]> {
  const results: ImportRowResult[] = [];
  for (let start = 0; start < rows.length; start += IMPORT_MAX_ROWS_PER_REQUEST) {
    const chunk = rows.slice(start, start + IMPORT_MAX_ROWS_PER_REQUEST);
    const res = await fetch("/api/portfolio/import", {
      method: "POST",
      headers: JSON_HEADERS,
      credentials: "same-origin",
      body: JSON.stringify({ rows: chunk }),
    });
    if (!res.ok) {
      throw new PortfolioApiError(await readErrorMessage(res, "Import failed"), res.status);
    }
    const body = (await res.json()) as { results: ImportRowResult[] };
    for (const r of body.results) results.push({ ...r, index: r.index + start });
  }
  return results;
}
