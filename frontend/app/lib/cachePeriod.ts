/**
 * How long market data and the pages that show it may be served.
 *
 * Read by serverMarketData.ts and by next.config.ts, so it must not import
 * anything that only works inside the app.
 */
import { getRevalidateSecret } from "./revalidateSecret";

/**
 * How long a market cache may be served without a refresh when the scraper
 * reports its runs. main.py calls POST /api/revalidate after every run that
 * wrote data, so this is only the backstop for a run that never reported
 * (scraper host down, hook misconfigured). One day, not an hour: a product is
 * re-priced once per UTC day, so an hourly clock re-ran the heaviest
 * queries many times a day for identical output (review F151, F123).
 *
 * Never raise this above a day, and never replace it with `revalidate: false`:
 * see PAGE_EXPIRE_SECONDS.
 */
const DAILY_BACKSTOP_SECONDS = 24 * 60 * 60;

/**
 * Without REVALIDATE_SECRET nothing can tell the site about a scrape, and a
 * day-long cache would show yesterday's prices. An hour is what the site used
 * before the hook existed.
 */
const NO_HOOK_SECONDS = 60 * 60;

/**
 * The ISR period of every page that reads the market caches too, because Next
 * takes the lowest revalidate it sees during a render.
 */
export const MARKET_CACHE_SECONDS =
  getRevalidateSecret() === null ? NO_HOOK_SECONDS : DAILY_BACKSTOP_SECONDS;

/**
 * The age at which a page is no longer served at all, but rendered again while
 * the visitor waits (`expireTime` in next.config.ts).
 *
 * The period above only makes a page stale. A stale page is still served once,
 * however old it is, and Next does not regenerate it for a prefetch, which is
 * how most visitors reach a product page. With Next's default of a year, a
 * product nobody opened for three weeks showed a three-week-old price as
 * today's, past the 14 days after which a price is withheld.
 *
 * Not lower than this: for a page past this age, Next also ignores the stored
 * market data, so each such page runs its queries again and has nothing to fall
 * back on when the database fails. The scraper hook drops pages without that
 * cost (app/api/revalidate/route.ts).
 *
 * Values that depend on the clock, not on new data (the 14-day cutoff, "days
 * since release"), can lag by this much when the scraper stops.
 */
export const PAGE_EXPIRE_SECONDS = 2 * MARKET_CACHE_SECONDS;

/**
 * How long after a report the hook expires everything once more.
 *
 * Next dates what it stores by the end of the work (file-system-cache.js, set).
 * A page or a reading that began with the old prices and ended after the report
 * therefore counted as new, and kept them until the next report, hours later.
 * By now such work is done: a read may take 8 s (READ_TIMEOUT_MS).
 */
export const EXPIRE_AGAIN_AFTER_MS = 10_000;
