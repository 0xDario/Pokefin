/**
 * POST /api/revalidate
 *
 * Called by the scraper (revalidate_hook.py, from main.py) after a run that
 * wrote prices or an exchange rate. Marks every market-data cache tag stale so
 * the next visit to each page regenerates it with fresh data, instead of
 * waiting for the time limit in serverMarketData.ts.
 *
 * Authenticated by a shared secret header, not by cookies, so the cookie CSRF
 * gate in lib/csrf.ts does not apply: no browser holds an ambient credential
 * for this route, and the scraper sends no Origin header. proxy.ts still
 * rate-limits it with the other /api/* routes.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { revalidateTag } from "next/cache";
import { NextResponse, type NextRequest } from "next/server";
import { SCRAPE_REVALIDATED_TAGS } from "../../lib/cacheTags";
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

  for (const tag of SCRAPE_REVALIDATED_TAGS) {
    // "max": stale-while-revalidate. The next visitor to each page gets the
    // current page instantly and triggers a background regeneration; during
    // that regeneration the stale data caches are refreshed in the foreground
    // (unstable-cache.js:207-214), so the regenerated page has the new prices.
    revalidateTag(tag, "max");
  }

  return NextResponse.json(
    { revalidated: SCRAPE_REVALIDATED_TAGS, at: new Date().toISOString() },
    { headers: NO_STORE }
  );
}
