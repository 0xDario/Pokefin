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
 * Anybody may call it. It asks the database once in ten seconds at most, and does
 * something only when there is something new.
 */
import { randomUUID } from "node:crypto";
import { unstable_cache } from "next/cache";
import { NextResponse } from "next/server";
import { logCaughtError } from "../../lib/logger";
import { createMarketDataSupabaseClient } from "../../lib/marketDatabase";
import { expireMarketData } from "../../lib/server/expireMarketData";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };
const ASK_EVERY_MS = 10_000;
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

// The time is only there to be part of the key.
const readNewestNow = unstable_cache((slot: number) => (void slot, readNewest()), ["newest-reading"], {
  revalidate: ASK_EVERY_MS / 1000,
});

/** Whether no call before, since the last release, has seen this reading. */
async function isNew(reading: string): Promise<boolean> {
  const mine = randomUUID();
  const first = await unstable_cache(
    async () => mine,
    ["reading-seen", process.env.NEXT_PUBLIC_BUILD_ID ?? "", reading],
    { revalidate: WEEK_SECONDS }
  )();
  return first === mine;
}

export async function GET() {
  try {
    const refreshed = await isNew(await readNewestNow(Math.floor(Date.now() / ASK_EVERY_MS)));
    if (refreshed) expireMarketData();
    return NextResponse.json({ refreshed }, { headers: NO_STORE });
  } catch (error) {
    logCaughtError("refresh_check_failed", error);
    return NextResponse.json({ error: "The database did not answer" }, { status: 503, headers: NO_STORE });
  }
}
