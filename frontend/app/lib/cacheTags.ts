/**
 * Cache tags carried by the market-data caches in serverMarketData.ts.
 *
 * server/expireMarketData.ts refreshes exactly these after each scraper run,
 * so a cache that is not tagged here waits for the daily backstop instead.
 */
export const CACHE_TAGS = {
  exchangeRate: "exchange-rate",
  marketProducts: "market-products",
  setAnalytics: "set-analytics",
  /** On every page that shows market data, and on no data: see readForPage. */
  marketPages: "market-pages",
  /** On those of them that a failed read left with a gap or with older figures: see readForPage. */
  incompletePages: "incomplete-pages",
  /** On the copies for route handlers, which would hand out a stale entry: see currentRead. */
  currentData: "current-data",
} as const;

export type CacheTag = (typeof CACHE_TAGS)[keyof typeof CACHE_TAGS];

/** Every data tag a scraper run can make stale: prices, volume, listings and the rate. */
export const SCRAPE_REVALIDATED_TAGS: readonly CacheTag[] = [
  CACHE_TAGS.marketProducts,
  CACHE_TAGS.setAnalytics,
  CACHE_TAGS.exchangeRate,
];
