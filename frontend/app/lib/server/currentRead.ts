import "server-only";

import { unstable_cache } from "next/cache";
import { MARKET_CACHE_SECONDS } from "../cachePeriod";
import { CACHE_TAGS } from "../cacheTags";

/**
 * How long a request waits for the database when there is an older answer to
 * show, unless the caller says otherwise. As long as one read may take
 * (marketDatabase.ts); the browser gives up after 30 s.
 */
export const CURRENT_READ_WAIT_MS = 8_000;

/**
 * A cached read for route handlers.
 *
 * In a page, unstable_cache refreshes a stale entry before it is used. In a
 * route handler it hands out the stale entry, however old, and refreshes it
 * afterwards: the first portfolio after a scrape showed the prices from before
 * it. So this keeps an entry of its own that is never stale, only there or not:
 * the scraper hook drops it (CACHE_TAGS.currentData), and the period in its key
 * does when the hook did not come. `kept` is the ordinary cache of the same
 * data. Its entry, of any age, is the answer when the database gives none.
 *
 * Rejects when neither has an answer.
 */
export function currentRead<T>(
  key: string,
  read: () => Promise<T>,
  kept: () => Promise<T>
): (waitMs?: number) => Promise<T> {
  // The period is only there to be part of the key.
  const readPeriod = unstable_cache((period: number) => (void period, read()), [key], {
    revalidate: MARKET_CACHE_SECONDS,
    tags: [CACHE_TAGS.currentData],
  });

  return async (waitMs = CURRENT_READ_WAIT_MS) => {
    // Started now, so that both share one read when neither has an entry.
    const older = kept();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("no answer in time")), waitMs);
    });
    // Each may fail after the other has answered.
    older.catch(() => {});
    limit.catch(() => {});
    try {
      const period = Math.floor(Date.now() / (MARKET_CACHE_SECONDS * 1000));
      return await Promise.race([readPeriod(period), limit]);
    } catch {
      return await Promise.race([older, limit]);
    } finally {
      clearTimeout(timer);
    }
  };
}
