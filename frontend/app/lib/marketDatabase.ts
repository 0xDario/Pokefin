import "server-only";

import { createClient } from "@supabase/supabase-js";
import { logWarning } from "./logger";
import { NO_LIBRARY_RETRIES, sendRead } from "./requests";

const supabaseUrl =
  process.env.NEXT_PUBLIC_SUPABASE_URL || "https://placeholder.supabase.invalid";
const supabaseAnonKey =
  process.env.NEXT_PUBLIC_SUPABASE_KEY || "placeholder-key";

if (
  !process.env.NEXT_PUBLIC_SUPABASE_URL ||
  !process.env.NEXT_PUBLIC_SUPABASE_KEY
) {
  logWarning(
    "server_market_data_env_missing",
    "NEXT_PUBLIC_SUPABASE_URL or NEXT_PUBLIC_SUPABASE_KEY is unset; using placeholders, runtime calls will fail."
  );
}

/**
 * How many market-data requests one server process may have open at a time.
 *
 * The database API has a small connection pool (10 by default) that browsers
 * share. A product page needs three queries, so a handful of pages
 * regenerating together used to ask for more connections than there are, and
 * the ones left waiting failed with PGRST003 after 10 seconds. Queued here
 * instead, they only take a little longer.
 */
export const MAX_OPEN_READS = 4;

/**
 * During a build nobody waits, and a page that gets no data stays empty or
 * fails the build. So a read then gets longer than the database lets it take
 * (10 s waiting for a connection plus the anon role's 3 s statement limit), and
 * a failed read never holds up the next one.
 */
const IS_BUILD = process.env.NEXT_PHASE === "phase-production-build";
const BUILD_READ_TIMEOUT_MS = 20_000;

/**
 * On the live site a visitor may be waiting, and there is nearly always an
 * older copy to show. This is room for the 3 s limit and a short wait for a
 * connection.
 */
export const READ_TIMEOUT_MS = 8_000;

/**
 * When a read has waited this long, one small read finds out whether the
 * database still answers at all (see checkDatabase). It tells soon enough for
 * nobody to wait longer than for the read that hangs.
 */
export const CHECK_AFTER_MS = 1_000;

/** Room for the 3 s limit. */
export const CHECK_TIMEOUT_MS = 4_000;

/**
 * How long a query that failed slowly is not asked again, and how long nothing
 * at all is asked when the check failed too. Reads then fail at once and the
 * caches hand out their last good copy. Without this, a page waited for each of
 * its reads in turn, and other pages waited for their slots.
 *
 * Longer than the 13 s that the database can still be busy with a request given
 * up here, so MAX_OPEN_READS holds for the database as well.
 */
export const PAUSE_MS = 30_000;

/** A database that is down says so sooner than this, and may be asked again. */
const SLOW_FAILURE_MS = 2_000;

/**
 * Whether a request without an answer was held up by the database. One that
 * took longer than its own limit was not: Vercel stops a server that has
 * nothing left to answer, also in the middle of a request.
 */
const wasSlow = (startedAt: number, limitMs: number) => {
  const took = Date.now() - startedAt;
  return took >= SLOW_FAILURE_MS && took < limitMs + 1_000;
};

let openReads = 0;
const waiting: Array<() => void> = [];
/** 0 while the database is well. */
let pausedUntil = 0;
/** The check that is running, if any. Never rejects. */
let check: Promise<void> | null = null;
/** Ends it: a read that is answered says as much. */
let answered = new AbortController();
/** The queries that failed slowly when they were last asked, and when that was. */
const failedAt = new Map<string, number>();

async function takeSlot(): Promise<void> {
  if (openReads < MAX_OPEN_READS) {
    openReads += 1;
    return;
  }
  // The slot is handed over by freeSlot, so openReads does not change.
  await new Promise<void>((resolve) => waiting.push(resolve));
}

function freeSlot(): void {
  const next = waiting.shift();
  if (next) next();
  else openReads -= 1;
}

/** One of several database functions, or one product's rows. */
const queryOf = (input: RequestInfo | URL, init?: RequestInit) =>
  typeof init?.body === "string" ? `${input} ${init.body}` : String(input);

/**
 * Asks for about what one product page shows, and pauses everything when that
 * gets no answer either.
 *
 * Failed reads alone cannot tell: the heaviest queries are sent side by side,
 * so all of them can be cancelled while a product page would have its few rows
 * in no time. Such a page may have no older copy, and would be stored without
 * its chart and sales. Takes no slot, because reads that hang may hold them all.
 */
function checkDatabase(): Promise<void> {
  check ??= (async () => {
    const startedAt = Date.now();
    answered = new AbortController();
    const { signal } = answered;
    try {
      const { status } = await createMarketClient((input, init) => fetch(input, init))
        .from("product_price_history")
        .select("usd_price, recorded_at")
        .order("product_id")
        .order("recorded_at")
        .limit(365)
        .abortSignal(AbortSignal.any([signal, AbortSignal.timeout(CHECK_TIMEOUT_MS)]));
      // The library reports a request without an answer as status 0.
      const isWell = signal.aborted || (status > 0 && status < 500);
      pausedUntil = !isWell && wasSlow(startedAt, CHECK_TIMEOUT_MS) ? Date.now() + PAUSE_MS : 0;
    } finally {
      check = null;
    }
  })();
  return check;
}

/** Sends one read, and remembers the query when it fails slowly. */
async function ask(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const query = queryOf(input, init);
  const startedAt = Date.now();
  const noteFailure = () => {
    if (init?.signal?.aborted || !wasSlow(startedAt, READ_TIMEOUT_MS)) return;
    failedAt.set(query, Date.now());
  };
  const waitedLong = setTimeout(() => {
    if (!isPaused()) void checkDatabase();
  }, CHECK_AFTER_MS);
  const signal = init?.signal ?? AbortSignal.timeout(READ_TIMEOUT_MS);
  try {
    const response = await sendRead(() => fetch(input, { ...init, signal }));
    if (response.status >= 500) noteFailure();
    else failedAt.delete(query);
    if (response.ok) {
      answered.abort();
      // A read may take longer than the check, which then gave up too early.
      pausedUntil = 0;
    }
    return response;
  } catch (error) {
    noteFailure();
    throw error;
  } finally {
    clearTimeout(waitedLong);
  }
}

/** Of a read that failed without a question to the database, because of a pause. */
export const NOT_ASKED = "not asked: the database did not answer a moment ago";

const isPaused = () => Date.now() < pausedUntil;

/** Whether nothing at all is asked now. Waits for the outcome of a check. */
export async function isDatabasePaused(): Promise<boolean> {
  await check;
  return isPaused();
}

const isQueryPaused = (query: string) =>
  Date.now() < (failedAt.get(query) ?? -Infinity) + PAUSE_MS;

/**
 * fetch() that waits for a free slot, and fails at once during a pause, also
 * during one of this query alone.
 * PostgREST has released its connection once the response starts.
 */
export async function limitedFetch(
  input: RequestInfo | URL,
  init?: RequestInit
): Promise<Response> {
  await takeSlot();
  try {
    if (IS_BUILD) {
      const signal = init?.signal ?? AbortSignal.timeout(BUILD_READ_TIMEOUT_MS);
      return await sendRead(() => fetch(input, { ...init, signal }));
    }
    // After a pause nothing is asked before the database has answered a check.
    if (check || (pausedUntil !== 0 && !isPaused())) await checkDatabase();
    if (isPaused() || isQueryPaused(queryOf(input, init))) {
      throw new Error(NOT_ASKED);
    }
    return await ask(input, init);
  } finally {
    freeSlot();
  }
}

function createMarketClient(fetchWith: typeof fetch) {
  return createClient(supabaseUrl, supabaseAnonKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
    db: NO_LIBRARY_RETRIES,
    global: { fetch: fetchWith },
  });
}

/** Anonymous client for public market data. Never carries a user's session. */
export const createMarketDataSupabaseClient = () => createMarketClient(limitedFetch);

export type MarketDataSupabaseClient = ReturnType<
  typeof createMarketDataSupabaseClient
>;
