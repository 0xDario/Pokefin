-- Migration: Index-driven reads in the volume metrics RPC (review finding
-- F148).
--
-- get_market_product_volume_metrics (last defined in 0022) read two CTEs over
-- the whole history with no date bound:
--   * day_freshness: max(bucket_date) over every product_sales_history row
--     with granularity = 'day' and a non-NULL quantity_sold, a sequential
--     scan plus hash aggregate over every daily and weekly bucket ever
--     written;
--   * latest_listings: DISTINCT ON (product_id) over every
--     product_listings_history row, which visits every index entry.
-- Cost grows linearly with history (measured on 306 products: about 45 ms at
-- 90 days of data, 420 ms at 5 years). The server calls it through the anon
-- key, so a slow call would eventually hit the 3 s anon statement_timeout
-- (0009) and blank the volume and listings columns for an hour.
--
-- Both CTEs become one "ORDER BY date DESC LIMIT 1" probe per active product
-- on the existing (product_id, date DESC) indexes from 0015. No new index
-- (a partial index was considered and measured: it does not make DISTINCT ON
-- index-ordered per product). Measured at 5 years of data: 22 ms instead of
-- about 420 ms, identical output.
--
--  * day_freshness also keeps a 63-day bound (the window sales_agg already
--    reads). Its only use is "newest_day_bucket >= current_date - 3", so a
--    product whose newest usable daily bucket is older than 63 days was
--    already treated as stale, and a NULL fails that test the same way. The
--    bound caps the probe for products whose daily data stopped.
--  * latest_listings is NOT bounded in time: listings_snapshot_date is
--    returned for stale products too ("so a caller can still say when data
--    was last seen", 0022), and a date bound would turn it NULL for
--    long-stale products. The inner LATERAL join keeps 0022's behaviour: a
--    product with no snapshot has no latest_listings row, so the final LEFT
--    JOIN reports NULLs, as before.
--
-- Every other line of the function is 0022 verbatim. Same RETURNS TABLE, so
-- CREATE OR REPLACE keeps the ACL; the search_path pin is re-applied below.
--
-- Idempotent.
--
-- Verification:
--   python verify_migration.py migrations/0027_bounded_volume_metrics.sql
--   (run the printed SQL; expect one row, OK)
--
--   -- Both indexes the probes use exist (expect 2 rows):
--   SELECT indexname FROM pg_indexes
--    WHERE schemaname = 'public'
--      AND indexname IN ('product_sales_history_product_id_bucket_date_idx',
--                        'product_listings_history_product_id_snapshot_date_idx');

CREATE OR REPLACE FUNCTION public.get_market_product_volume_metrics()
RETURNS TABLE (
  product_id bigint,
  units_sold_7d bigint,
  units_sold_30d bigint,
  units_sold_prior_30d bigint,
  transaction_count_30d bigint,
  active_listings integer,
  total_quantity_available integer,
  lowest_listing_price double precision,
  listings_snapshot_date date
)
LANGUAGE sql
STABLE
AS $$
WITH active_products AS (
  SELECT p.id
  FROM public.products p
  WHERE p.active = true
),
-- Freshness must come from buckets that carry a real quantity. A row whose
-- quantity failed to parse means the day was visited but its value is
-- unknown; letting its date advance newest_day_bucket would make a run of
-- unusable trailing buckets look like fresh collection and let a stale
-- partial sum publish as complete.
--
-- One backward probe per product of (product_id, bucket_date DESC)
-- (product_sales_history_product_id_bucket_date_idx, 0015), bounded to the 63
-- days sales_agg already reads (see the header). The only consumer is
-- "newest_day_bucket >= current_date - 3", so a bucket older than that can
-- never change the output, and NULL fails that test the same way.
day_freshness AS (
  SELECT
    ap.id AS product_id,
    (SELECT sh.bucket_date
       FROM public.product_sales_history sh
      WHERE sh.product_id = ap.id
        AND sh.granularity = 'day'
        AND sh.quantity_sold IS NOT NULL
        AND sh.bucket_date >= current_date - 63
      ORDER BY sh.bucket_date DESC
      LIMIT 1) AS newest_day_bucket
  FROM active_products ap
),
sales_agg AS (
  SELECT
    sh.product_id,

    SUM(sh.quantity_sold) FILTER (
      WHERE sh.granularity = 'day' AND sh.bucket_date >= current_date - 6
    ) AS units_sold_7d,
    COUNT(*) FILTER (
      WHERE sh.granularity = 'day' AND sh.quantity_sold IS NOT NULL
        AND sh.bucket_date >= current_date - 6
    ) AS days_7d,
    (MAX(sh.bucket_date) FILTER (
       WHERE sh.granularity = 'day' AND sh.quantity_sold IS NOT NULL
         AND sh.bucket_date >= current_date - 6
     ) - MIN(sh.bucket_date) FILTER (
       WHERE sh.granularity = 'day' AND sh.quantity_sold IS NOT NULL
         AND sh.bucket_date >= current_date - 6
     ) + 1) AS span_7d,

    SUM(sh.quantity_sold) FILTER (
      WHERE sh.granularity = 'day' AND sh.bucket_date >= current_date - 29
    ) AS units_sold_30d,
    COUNT(*) FILTER (
      WHERE sh.granularity = 'day' AND sh.quantity_sold IS NOT NULL
        AND sh.bucket_date >= current_date - 29
    ) AS days_30d,
    (MAX(sh.bucket_date) FILTER (
       WHERE sh.granularity = 'day' AND sh.quantity_sold IS NOT NULL
         AND sh.bucket_date >= current_date - 29
     ) - MIN(sh.bucket_date) FILTER (
       WHERE sh.granularity = 'day' AND sh.quantity_sold IS NOT NULL
         AND sh.bucket_date >= current_date - 29
     ) + 1) AS span_30d,

    SUM(sh.quantity_sold) FILTER (
      WHERE sh.granularity = 'day'
        AND sh.bucket_date BETWEEN current_date - 59 AND current_date - 30
    ) AS prior_30d_day,
    COUNT(*) FILTER (
      WHERE sh.granularity = 'day'
        AND sh.quantity_sold IS NOT NULL
        AND sh.bucket_date BETWEEN current_date - 59 AND current_date - 30
    ) AS prior_day_coverage,
    -- Span of the prior window's collected days, so a hole in the middle is
    -- caught the same way it is for the 7d/30d windows.
    (MAX(sh.bucket_date) FILTER (
       WHERE sh.granularity = 'day' AND sh.quantity_sold IS NOT NULL
         AND sh.bucket_date BETWEEN current_date - 59 AND current_date - 30
     ) - MIN(sh.bucket_date) FILTER (
       WHERE sh.granularity = 'day' AND sh.quantity_sold IS NOT NULL
         AND sh.bucket_date BETWEEN current_date - 59 AND current_date - 30
     ) + 1) AS prior_span,
    ROUND(SUM(sh.quantity_sold) FILTER (
      WHERE sh.granularity = 'week'
        AND sh.quantity_sold IS NOT NULL
        AND sh.bucket_date BETWEEN current_date - 63 AND current_date - 36
    ) * 30.0 / 28)::bigint AS prior_30d_week,
    -- The 28-day fallback range spans exactly four Monday buckets, and the
    -- sum above is scaled 30/28 on that basis. With one missing -- an
    -- interrupted annual backfill, a failed upsert, a null quantity --
    -- scaling anyway understates the trend denominator and inflates the
    -- trend, so the fallback is only usable when all four are present.
    COUNT(*) FILTER (
      WHERE sh.granularity = 'week'
        AND sh.quantity_sold IS NOT NULL
        AND sh.bucket_date BETWEEN current_date - 63 AND current_date - 36
    ) AS prior_week_buckets,

    SUM(sh.transaction_count) FILTER (
      WHERE sh.granularity = 'day' AND sh.bucket_date >= current_date - 29
    ) AS transaction_count_30d
  FROM public.product_sales_history sh
  JOIN active_products ap ON ap.id = sh.product_id
  WHERE sh.bucket_date >= current_date - 63
  GROUP BY sh.product_id
)
-- Newest snapshot per product: one backward probe of (product_id,
-- snapshot_date DESC) (product_listings_history_product_id_snapshot_date_idx,
-- 0015; UNIQUE (product_id, snapshot_date) makes it deterministic). Not
-- bounded in time on purpose: listings_snapshot_date is returned for stale
-- products too (see the header).
, latest_listings AS (
  SELECT
    ap.id AS product_id,
    l.active_listings,
    l.total_quantity_available,
    l.lowest_listing_price,
    l.snapshot_date
  FROM active_products ap
  JOIN LATERAL (
    SELECT lh.active_listings, lh.total_quantity_available,
           lh.lowest_listing_price, lh.snapshot_date
    FROM public.product_listings_history lh
    WHERE lh.product_id = ap.id
    ORDER BY lh.snapshot_date DESC
    LIMIT 1
  ) l ON true
)
SELECT
  ap.id AS product_id,
  -- 3 = DAILY_DATA_STALENESS_TOLERANCE_DAYS in frontend/app/lib/marketPulse.ts.
  -- A window reports only when it is fresh AND its collected days are unbroken.
  CASE WHEN df.newest_day_bucket >= current_date - 3
        AND sa.days_7d > 0 AND sa.days_7d = sa.span_7d
       THEN sa.units_sold_7d END AS units_sold_7d,
  CASE WHEN df.newest_day_bucket >= current_date - 3
        AND sa.days_30d > 0 AND sa.days_30d = sa.span_30d
       THEN sa.units_sold_30d END AS units_sold_30d,
  -- Exact beats larger, but only when the daily record is both complete
  -- enough and unbroken; otherwise the scaled weekly estimate is the better
  -- denominator. Mirrors getPriorUnitsSold30d() in marketPulse.ts, which gets
  -- its daily figure from getUnitsSoldWindow() and so already returns null on
  -- an interior hole.
  CASE
    WHEN sa.prior_day_coverage >= 28
     AND sa.prior_day_coverage = sa.prior_span
     AND sa.prior_30d_day IS NOT NULL
      THEN sa.prior_30d_day
    WHEN sa.prior_week_buckets = 4 THEN sa.prior_30d_week
    ELSE sa.prior_30d_day
  END AS units_sold_prior_30d,
  -- Transaction count shares the 30d window, so it shares the 30d guard.
  CASE WHEN df.newest_day_bucket >= current_date - 3
        AND sa.days_30d > 0 AND sa.days_30d = sa.span_30d
       THEN sa.transaction_count_30d END AS transaction_count_30d,
  -- 3 = LISTINGS_STALENESS_TOLERANCE_DAYS in frontend/app/lib/marketPulse.ts.
  -- Listings are snapshotted once per product per day; past that tolerance
  -- the depth describes a market that no longer exists, so report nothing
  -- rather than presenting it as current. listings_snapshot_date is left
  -- populated either way so a caller can still say when data was last seen.
  CASE WHEN ll.snapshot_date >= current_date - 3
       THEN ll.active_listings END AS active_listings,
  CASE WHEN ll.snapshot_date >= current_date - 3
       THEN ll.total_quantity_available END AS total_quantity_available,
  CASE WHEN ll.snapshot_date >= current_date - 3
       THEN ll.lowest_listing_price END AS lowest_listing_price,
  ll.snapshot_date AS listings_snapshot_date
FROM active_products ap
LEFT JOIN sales_agg sa ON sa.product_id = ap.id
LEFT JOIN day_freshness df ON df.product_id = ap.id
LEFT JOIN latest_listings ll ON ll.product_id = ap.id;
$$;

ALTER FUNCTION public.get_market_product_volume_metrics()
  SET search_path = public;
