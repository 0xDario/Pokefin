/**
 * GET /api/refresh
 *
 * Vercel calls this every five minutes (crons in vercel.json). When the database
 * has a newer reading than at the last call, it does what the scraper's own
 * report does (api/revalidate). So new prices show within minutes also when that
 * report is not set up or gets lost. And once after each release: Vercel keeps
 * the stored data of the release before, and the product pages would show older
 * prices than the lists, which the build has just made.
 *
 * Anybody may call it. Each server process asks the database once in ten seconds
 * at most, and does something only when there is something new.
 */
import { randomUUID } from "node:crypto";
import { unstable_cache } from "next/cache";
import { NextResponse } from "next/server";
import { logCaughtError } from "../../lib/logger";
import { createMarketDataSupabaseClient } from "../../lib/marketDatabase";
import { expireIncompletePages, expireMarketData } from "../../lib/server/expireMarketData";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };
const ASK_EVERY_MS = 10_000;
/** By then a short failure of the database is over, and its pause as well (PAUSE_MS). */
const SETTLED_AFTER_MS = 2 * 60_000;
const WEEK_SECONDS = 7 * 24 * 60 * 60;

/** When the scraper last read a price, and the newest exchange rate. */
async function readNewest(): Promise<string> {
  const supabase = createMarketDataSupabaseClient();
  const newest = await Promise.all([
    supabase.from("products").select("last_updated").order("last_updated", { ascending: false, nullsFirst: false }).limit(1),
    supabase.from("exchange_rates").select("recorded_at, usd_to_cad").order("recorded_at", { ascending: false }).limit(1),
  ]);
  for (const { error } of newest) if (error) throw error;
  return JSON.stringify(newest.map(({ data }) => data));
}

let asked: { slot: number; reading: Promise<string> } | null = null;

/** One question for all who call in the same ten seconds, also when it fails. */
function newestReading(): Promise<string> {
  const slot = Math.floor(Date.now() / ASK_EVERY_MS);
  if (asked?.slot !== slot) asked = { slot, reading: readNewest() };
  return asked.reading;
}

/** Which call was the first, since the last release, to do `what` for this reading. */
function firstCall(what: string, reading: string, mine: string): Promise<{ by: string; at: number }> {
  // Part of the key, because Vercel keeps what is stored here over a release.
  const release = process.env.NEXT_PUBLIC_BUILD_ID ?? "";
  return unstable_cache(async () => ({ by: mine, at: Date.now() }), [what, release, reading], { revalidate: WEEK_SECONDS })();
}

export async function GET() {
  try {
    const mine = randomUUID();
    const reading = await newestReading();
    const refresh = await firstCall("refresh", reading, mine);
    const refreshed = refresh.by === mine;
    if (refreshed) expireMarketData();
    // At the next call: a page that was opened while the database failed just
    // after the refresh has the old figures, and would show them once more.
    else if (Date.now() - refresh.at > SETTLED_AFTER_MS && (await firstCall("completion", reading, mine)).by === mine) {
      expireIncompletePages();
    }
    return NextResponse.json({ refreshed }, { headers: NO_STORE });
  } catch (error) {
    logCaughtError("refresh_check_failed", error);
    return NextResponse.json({ error: "The database did not answer" }, { status: 503, headers: NO_STORE });
  }
}
