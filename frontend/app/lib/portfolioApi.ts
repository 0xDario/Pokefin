import type {
  HoldingWithProduct,
  NewHoldingInput,
  PortfolioHistoryPoint,
  PortfolioPayload,
  UpdateHolding,
} from "../components/Portfolio/types";
import { ACCOUNT_CHANGED_CODE } from "./accountHeader";
import { AUTH_MESSAGES } from "./authErrors";
import { IMPORT_MAX_ROWS_PER_REQUEST, type ImportRowResult } from "./portfolioInput";
import { BLOCKED_REQUEST_MESSAGE, NETWORK_ERROR_MESSAGE } from "./userMessages";

/**
 * Browser-side client for the /api/portfolio route handlers.
 *
 * portfolios, portfolio_holdings and portfolio_lots are readable only by the
 * authenticated role (RLS plus migration 0013). The browser Supabase client in
 * lib/supabase.ts is always anonymous, because the session lives in an
 * HttpOnly cookie it cannot read, so every user-table read and write goes
 * through these same-origin routes, which build a cookie-backed server client.
 * Reference data (products, sets, market RPCs) stays on the anonymous client in
 * lib/portfolio.ts.
 *
 * `account` is accountHeaders() from useAuth(): the account the page shows.
 * Components go through usePortfolioData, which also tells the rest of the site
 * what a refusal says about the session.
 */
type AccountHeaders = Record<string, string>;

/** Longer than our routes may take, so it only ends a request that got stuck. */
const REQUEST_TIMEOUT_MS = 30_000;

/**
 * Why a request did not do what was asked.
 * - "signedOut": the session ended.
 * - "accountChanged": another account signed in elsewhere in this browser.
 * - "gone": the holding does not exist any more.
 * - "unclear": no answer, or one that does not say whether a change was saved.
 * - "refused": the server said no, and why. Nothing was changed.
 */
export type FailureReason = "signedOut" | "accountChanged" | "gone" | "unclear" | "refused";

/** `message` is ready to show. */
export class PortfolioApiError extends Error {
  readonly status: number;
  readonly reason: FailureReason;
  constructor(message: string, status: number, reason: FailureReason = "refused") {
    super(message);
    this.name = "PortfolioApiError";
    this.status = status;
    this.reason = reason;
  }
}

export const HOLDING_GONE_MESSAGE =
  "This holding was already deleted, in another tab or on another device.";

async function readFailure(res: Response, fallback: string): Promise<PortfolioApiError> {
  const { status } = res;
  if (status === 401) return new PortfolioApiError(AUTH_MESSAGES.sessionExpired, status, "signedOut");
  if (status === 403) return new PortfolioApiError(BLOCKED_REQUEST_MESSAGE, status);
  if (status === 429) {
    return new PortfolioApiError("Too many requests. Please wait a minute and try again.", status);
  }
  const body = (await res.json().catch(() => null)) as { error?: unknown; code?: unknown } | null;
  const message = typeof body?.error === "string" ? body.error : fallback;
  // Our own 503: the session could not be checked, so nothing was tried.
  if (status === 503 && message !== fallback) return new PortfolioApiError(message, status);
  if (status >= 500) return new PortfolioApiError(fallback, status, "unclear");
  if (body?.code === ACCOUNT_CHANGED_CODE) {
    return new PortfolioApiError(message, status, "accountChanged");
  }
  return new PortfolioApiError(message, status);
}

/** The answer's body. Throws PortfolioApiError, or the abort of `signal`. */
async function request<T>(
  path: string,
  fallback: string,
  { method = "GET", body, account, signal }: {
    method?: "GET" | "POST" | "PATCH" | "DELETE";
    body?: unknown;
    account?: AccountHeaders;
    signal?: AbortSignal;
  } = {}
): Promise<T> {
  // Not AbortSignal.any: Safari has it only since 17.4.
  const controller = new AbortController();
  const stop = () => controller.abort();
  const timer = setTimeout(stop, REQUEST_TIMEOUT_MS);
  if (signal?.aborted) stop();
  signal?.addEventListener("abort", stop);
  try {
    const res = await fetch(`/api/portfolio${path}`, {
      method,
      headers: {
        "x-pokefin-request": "1",
        ...(method !== "GET" && { "Content-Type": "application/json" }),
        ...account,
      },
      credentials: "same-origin",
      cache: "no-store",
      signal: controller.signal,
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    if (!res.ok) throw await readFailure(res, fallback);
    return (await res.json()) as T;
  } catch (error) {
    if (error instanceof PortfolioApiError || signal?.aborted) throw error;
    throw new PortfolioApiError(NETWORK_ERROR_MESSAGE, 0, "unclear");
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
  }
}

export function fetchPortfolio(
  signal?: AbortSignal,
  account?: AccountHeaders
): Promise<PortfolioPayload> {
  return request("", "Failed to load portfolio", { signal, account });
}

/** The caller's portfolio value history in USD. "all" starts at the first priced day. */
export async function fetchPortfolioHistory(
  days: number | "all",
  signal?: AbortSignal,
  account?: AccountHeaders
): Promise<PortfolioHistoryPoint[]> {
  const body = await request<{ points?: PortfolioHistoryPoint[] }>(
    `/history?days=${days}`,
    "Failed to load portfolio history",
    { signal, account }
  );
  return Array.isArray(body.points) ? body.points : [];
}

/**
 * Sent again with the same idempotency key, a holding that did arrive is found
 * instead of added twice.
 */
export async function addHolding(
  input: NewHoldingInput,
  account?: AccountHeaders
): Promise<HoldingWithProduct> {
  const body = await request<{ holding: HoldingWithProduct }>(
    "/holdings",
    "We couldn't add this holding. Please try again.",
    { method: "POST", body: input, account }
  );
  return body.holding;
}

/** Changes the given fields only. */
export async function updateHolding(
  holdingId: number,
  updates: UpdateHolding,
  account?: AccountHeaders
): Promise<HoldingWithProduct> {
  try {
    const body = await request<{ holding: HoldingWithProduct }>(
      `/holdings/${holdingId}`,
      "We couldn't save your changes. Please try again.",
      { method: "PATCH", body: updates, account }
    );
    return body.holding;
  } catch (error) {
    if (error instanceof PortfolioApiError && error.status === 404) {
      throw new PortfolioApiError(HOLDING_GONE_MESSAGE, 404, "gone");
    }
    throw error;
  }
}

/** A holding that is already gone counts as deleted: that is what was asked for. */
export async function deleteHolding(holdingId: number, account?: AccountHeaders): Promise<void> {
  try {
    await request(
      `/holdings/${holdingId}`,
      "We couldn't delete this holding. Please try again.",
      { method: "DELETE", account }
    );
  } catch (error) {
    if (!(error instanceof PortfolioApiError && error.status === 404)) throw error;
  }
}

/**
 * Sends rows in chunks of IMPORT_MAX_ROWS_PER_REQUEST, sequentially, and
 * returns one result per input row with `index` re-based onto `rows`. Throws
 * PortfolioApiError when a chunk fails as a whole. Rows of earlier chunks are
 * saved by then: `onAnswer` gets the results of each chunk as they arrive. A
 * retry with the same keys reports a saved row as "duplicate".
 */
export async function importHoldingRows(
  rows: NewHoldingInput[],
  account?: AccountHeaders,
  onAnswer?: (results: ImportRowResult[]) => void
): Promise<ImportRowResult[]> {
  const results: ImportRowResult[] = [];
  for (let start = 0; start < rows.length; start += IMPORT_MAX_ROWS_PER_REQUEST) {
    const chunk = rows.slice(start, start + IMPORT_MAX_ROWS_PER_REQUEST);
    const body = await request<{ results: ImportRowResult[] }>("/import", "Import failed", {
      method: "POST",
      body: { rows: chunk },
      account,
    });
    const answer = body.results.map((r) => ({ ...r, index: r.index + start }));
    results.push(...answer);
    onAnswer?.(answer);
  }
  return results;
}
