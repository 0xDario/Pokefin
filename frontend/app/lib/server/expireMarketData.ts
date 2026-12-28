import "server-only";

import { revalidateTag } from "next/cache";
import { after } from "next/server";
import { EXPIRE_AGAIN_AFTER_MS } from "../cachePeriod";
import { CACHE_TAGS, SCRAPE_REVALIDATED_TAGS } from "../cacheTags";

function expire(): void {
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

/**
 * For a route handler that knows of new prices: from the next request on, every
 * page shows them. Once more ten seconds later, see EXPIRE_AGAIN_AFTER_MS.
 */
export function expireMarketData(): void {
  expire();
  after(async () => {
    await new Promise((resolve) => setTimeout(resolve, EXPIRE_AGAIN_AFTER_MS));
    expire();
  });
}

/** Only the pages that were made while the database failed. All others stay. */
export function expireIncompletePages(): void {
  revalidateTag(CACHE_TAGS.incompletePages, { expire: 0 });
}
