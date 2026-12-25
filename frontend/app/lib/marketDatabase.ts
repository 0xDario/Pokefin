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
 * Longer than the database lets a read take (10 s waiting for a connection
 * plus the anon role's 3 s statement limit), so this only frees the slot of a
 * request that will never answer.
 */
const READ_TIMEOUT_MS = 20_000;

let openReads = 0;
const waiting: Array<() => void> = [];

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

/** fetch() that waits for a free slot. PostgREST has released its connection once the response starts. */
export async function limitedFetch(
  input: RequestInfo | URL,
  init?: RequestInit
): Promise<Response> {
  await takeSlot();
  try {
    const signal = init?.signal ?? AbortSignal.timeout(READ_TIMEOUT_MS);
    return await sendRead(() => fetch(input, { ...init, signal }));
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
