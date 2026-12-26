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
 * connection. The database may still be busy with a request that was given up
 * here, so its slot must not go to the next one: see PAUSE_MS.
 */
export const READ_TIMEOUT_MS = 8_000;

/**
 * How long nothing is asked after a read that failed slowly: no answer in time,
 * or no free connection (PGRST003). Reads then fail at once and the caches hand
 * out their last good copy. Without this, a page waited for each of its reads
 * in turn, and other pages waited for their slots.
 *
 * A cancelled statement alone stops only that query: the others may be quick,
 * and a product page that has no older copy needs them. See isAllSlow.
 *
 * Longer than the 13 s that the database can still be busy with a request given
 * up here, so MAX_OPEN_READS holds for the database as well.
 */
export const PAUSE_MS = 30_000;

/** The read that then finds out whether the database is back. Room for the 3 s limit. */
export const TRIAL_TIMEOUT_MS = 4_000;

/** A database that is down says so sooner than this, and may be asked again. */
const SLOW_FAILURE_MS = 2_000;

/** Postgres: "canceling statement due to statement timeout". */
const CANCELLED = "57014";

let openReads = 0;
const waiting: Array<() => void> = [];
/** 0 while the database is well. */
let pausedUntil = 0;
/** Settles with the read that ends a pause. Never rejects. */
let trial: Promise<unknown> | null = null;
/** The queries that were cancelled when they were last asked, and when that was. */
const cancelledAt = new Map<string, number>();
let lastAnswerAt = 0;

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
 * Whether the whole database is slow, now that `query` was cancelled: so was
 * another one, and no query was answered in between.
 */
function isAllSlow(query: string, askedAt: number): boolean {
  if (lastAnswerAt >= askedAt) return false;
  return [...cancelledAt].some(([other, at]) => other !== query && at > lastAnswerAt);
}

/** Sends one read, and starts a pause when it fails slowly. */
async function ask(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  timeoutMs: number
): Promise<Response> {
  const startedAt = Date.now();
  const query = queryOf(input, init);
  const noteFailure = (code?: unknown) => {
    if (IS_BUILD || init?.signal?.aborted || Date.now() - startedAt < SLOW_FAILURE_MS) return;
    if (code === CANCELLED) {
      const allSlow = isAllSlow(query, startedAt);
      cancelledAt.set(query, Date.now());
      if (!allSlow) return;
    }
    pausedUntil = Date.now() + PAUSE_MS;
  };
  const signal = init?.signal ?? AbortSignal.timeout(timeoutMs);
  try {
    const response = await sendRead(() => fetch(input, { ...init, signal }));
    if (response.status >= 500) {
      const problem = await response.clone().json().catch(() => null);
      noteFailure(problem?.code);
    } else {
      lastAnswerAt = Date.now();
      cancelledAt.delete(query);
    }
    return response;
  } catch (error) {
    noteFailure();
    throw error;
  }
}

/** True while nothing at all is asked. */
export const isDatabasePaused = () => Date.now() < pausedUntil;

const isQueryPaused = (query: string) =>
  Date.now() < (cancelledAt.get(query) ?? -Infinity) + PAUSE_MS;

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
    if (IS_BUILD) return await ask(input, init, BUILD_READ_TIMEOUT_MS);
    // Whoever comes during the trial shares its result: a page sends several
    // reads at once, and must not lose all but one of them.
    if (trial) await trial;
    if (isDatabasePaused() || isQueryPaused(queryOf(input, init))) {
      throw new Error("not asked: the database did not answer a moment ago");
    }
    if (pausedUntil === 0) return await ask(input, init, READ_TIMEOUT_MS);

    pausedUntil = 0;
    const answer = ask(input, init, TRIAL_TIMEOUT_MS);
    const done = () => {
      trial = null;
    };
    trial = answer.then(done, done);
    return await answer;
  } finally {
    freeSlot();
  }
}

/** Anonymous client for public market data. Never carries a user's session. */
export function createMarketDataSupabaseClient() {
  return createClient(supabaseUrl, supabaseAnonKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
    db: NO_LIBRARY_RETRIES,
    global: { fetch: limitedFetch },
  });
}

export type MarketDataSupabaseClient = ReturnType<
  typeof createMarketDataSupabaseClient
>;
