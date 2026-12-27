/**
 * POST /api/revalidate
 *
 * Called by the scraper (revalidate_hook.py, from main.py) after a run that
 * wrote prices or an exchange rate. The next request for each page then renders
 * it with fresh data, instead of waiting for the time limit in cachePeriod.ts.
 *
 * Authenticated by a shared secret header, not by cookies, so the cookie CSRF
 * gate in lib/csrf.ts does not apply: no browser holds an ambient credential
 * for this route, and the scraper sends no Origin header. proxy.ts still
 * rate-limits it with the other /api/* routes.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { revalidateTag } from "next/cache";
import { after, NextResponse, type NextRequest } from "next/server";
import { EXPIRE_AGAIN_AFTER_MS } from "../../lib/cachePeriod";
import { CACHE_TAGS, SCRAPE_REVALIDATED_TAGS } from "../../lib/cacheTags";
import { getRevalidateSecret } from "../../lib/revalidateSecret";

const SECRET_HEADER = "x-revalidate-secret";
const NO_STORE = { "Cache-Control": "no-store" };

function sha256(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

/** Constant-time: both sides are hashed to 32 bytes before comparing. */
function secretMatches(provided: string | null, expected: string): boolean {
  if (provided === null) return false;
  return timingSafeEqual(sha256(provided), sha256(expected));
}

function expireMarketData(): void {
  // The data goes stale, not away. A render refreshes stale data before using it
  // (unstable-cache.js, willConsumerServerCache), and falls back on it when the
  // database fails.
  for (const tag of SCRAPE_REVALIDATED_TAGS) {
    revalidateTag(tag, "max");
  }
  // The pages do go away, so the next request of any kind renders a new one. A
  // page that is only stale is served once more, and Next never regenerates it
  // for a prefetch (response-cache/index.js, handleGet): visitors who clicked
  // through from another page kept getting the old prices until someone
  // happened to load that address directly.
  revalidateTag(CACHE_TAGS.marketPages, { expire: 0 });
  // Likewise the portfolio's copy of the prices and rates (server/currentRead.ts).
  revalidateTag(CACHE_TAGS.currentData, { expire: 0 });
}

export async function POST(req: NextRequest) {
  // Read per request, not at module load, so a rotated secret and the tests
  // both take effect without a reload.
  const expected = getRevalidateSecret();
  if (expected === null) {
    // Fail closed: an unset or short secret never means "anyone may purge".
    return NextResponse.json(
      { error: "Revalidation is not configured" },
      { status: 503, headers: NO_STORE }
    );
  }

  if (!secretMatches(req.headers.get(SECRET_HEADER), expected)) {
    return NextResponse.json(
      { error: "Unauthorized" },
      { status: 401, headers: NO_STORE }
    );
  }

  expireMarketData();
  after(async () => {
    await new Promise((resolve) => setTimeout(resolve, EXPIRE_AGAIN_AFTER_MS));
    expireMarketData();
  });

  return NextResponse.json(
    { revalidated: SCRAPE_REVALIDATED_TAGS, at: new Date().toISOString() },
    { headers: NO_STORE }
  );
}
