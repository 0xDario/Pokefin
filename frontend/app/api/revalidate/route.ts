/**
 * POST /api/revalidate
 *
 * Called by the scraper (revalidate_hook.py, from main.py) after a run that
 * wrote prices or an exchange rate. The next request for each page then renders
 * it with fresh data. Without this call the site notices by itself, within five
 * minutes (api/refresh).
 *
 * Authenticated by a shared secret header, not by cookies, so the cookie CSRF
 * gate in lib/csrf.ts does not apply: no browser holds an ambient credential
 * for this route, and the scraper sends no Origin header. proxy.ts still
 * rate-limits it with the other /api/* routes.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { SCRAPE_REVALIDATED_TAGS } from "../../lib/cacheTags";
import { getRevalidateSecret } from "../../lib/revalidateSecret";
import { expireMarketData } from "../../lib/server/expireMarketData";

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

  expireMarketData();

  return NextResponse.json(
    { revalidated: SCRAPE_REVALIDATED_TAGS, at: new Date().toISOString() },
    { headers: NO_STORE }
  );
}
