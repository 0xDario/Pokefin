-- Migration: sales-volume windows end on the last complete day (WP38, review
-- finding N02), and a volume trend needs two complete windows.
--
-- 1. Windows end on the last complete day.
--
-- get_market_product_volume_metrics (last defined in 0027) summed the 7-day
-- and 30-day windows up to current_date. TCGplayer's bucket for the current
-- day is partial: main.py stores it on purpose and the next visit corrects it
-- (parse_daily_sales_buckets), and each product is visited about once a day
-- (every 23 hours). So a product's newest bucket is always the partial day of
-- its last visit, the "7d" window held at most six full days plus part of
-- one, and the prior 30-day window, which is complete, was compared against
-- a short current one. With flat demand of 10 units a day and a last visit
-- two days ago (newest bucket a partial 4) the old function returned
-- units_sold_7d = 44 (true 70), units_sold_30d = 274 against a prior 300 (a
-- -8.7% "trend"). The verifiers put the steady-state
-- bias at -2% to -5% on the 30-day trend and 7 to 21% low on the 7-day
-- figure, pushing products toward "Cooling off" and "Thin supply" on
-- /market, /prices and /product/[id].
--
-- Each product's windows now end on its anchor day: the day before its
-- newest usable daily bucket (the last complete day), never later than
-- yesterday. That holds while the newest bucket is inside the 3-day
-- freshness tolerance; a stale product keeps yesterday. The prior 30-day
-- window (anchor - 59 .. anchor - 30) and its weekly fallback (anchor - 63 ..
-- anchor - 36) move with the same anchor. Measured with the function itself
-- on flat demand of 10 a day whose newest bucket is a partial 4: 70 / 300 /
-- 300 for a last visit 0, 1, 2 and 3 days ago (0027: 7d 64, 54, 44, 34).
--
-- 2. units_sold_prior_30d is NULL unless the trend it feeds is fair.
--
-- The CASE that chose between the daily sum and the weekly estimate ended in
-- ELSE prior_30d_day, so when neither covered the window it returned the
-- partial sum anyway. For a set released 48 days ago that is 19 days of sales
-- set against 30: Delta Reign Booster Bundles, selling 19% fewer a day, showed
-- +27.87% and "Distribution". The column is now NULL (shown as "--") unless
--   * the current 30-day window is complete (at least 28 unbroken days), and
--   * the prior one is too, by days or by all four weekly buckets, and
--   * the set was released on or before the first day of that prior window.
--     TCGplayer can return zero buckets from before a release; they look like
--     a complete window in which nothing sold.
-- units_sold_7d and units_sold_30d still report a young product's total.
--
-- 3. A day without a quantity withholds every window it falls in.
--
-- 0027 compared the first and the last collected day inside the window, so a
-- hole on the window's own first or last day went unseen and a sum of 29 days
-- was shown as 30. With the windows ending yesterday that would also have been
-- the case for a hole right before the newest bucket. A window now has to have
-- a quantity on every day from the product's first one to the window's end.
--
-- Unchanged: the freshness gate (newest usable daily bucket at least
-- current_date - 3), the preference for exact days over the weekly estimate
-- (0017, 0021), the listings columns and day_freshness/latest_listings
-- exactly as 0027 wrote them. Mirrored by
-- getVolumeWindowAnchorKey(), getUnitsSoldWindow() and getPriorUnitsSold30d()
-- in frontend/app/lib/marketPulse.ts, which the /product/[id] page uses; keep
-- both sides in sync.
--
-- Cost: 38 ms before, 40 ms after (medians on production-size data: 328
-- products, 85k sales rows, 46k listings, production's planner settings).
--
-- Same RETURNS TABLE, so CREATE OR REPLACE keeps the ACL; the search_path pin
-- is re-applied below. Idempotent. The site works before and after it.
--
-- Verification:
--   python verify_migration.py migrations/0037_volume_windows_complete_days.sql
--   (run the printed SQL; expect one row, OK)
--
--   -- Before applying, what changes for each product. Read only.
--   -- audits/remediation/sql/market-data-live-vs-new-readonly.sql
--
--   -- No product publishes a 7d figure larger than its 30d figure (expect 0):
--   SELECT count(*) FROM public.get_market_product_volume_metrics()
--    WHERE units_sold_7d > units_sold_30d;
--
--   -- Still fast (expect well under 100 ms):
--   EXPLAIN ANALYZE SELECT * FROM public.get_market_product_volume_metrics();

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
  SELECT p.id, s.release_date
  FROM public.products p
  LEFT JOIN public.sets s ON s.id = p.set_id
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
-- Where each product's current windows end (WP38, review N02). TCGplayer's
-- bucket for the day of a visit is partial: the scraper stores it on purpose
-- and fixes it on its next visit (main.py parse_daily_sales_buckets), and it
-- visits each product about once a day. A product's newest bucket is
-- therefore the partial day of its last visit, and the day before it is the
-- last complete one. Windows that ended at current_date summed at most 6 full
-- days plus a fraction of one: flat demand read as a falling volume trend and
-- the 7d figure ran 7 to 21% low. The windows now end on the day before the
-- newest usable bucket, and never later than yesterday (a bucket dated today
-- or later cannot move the end forward). The prior 30-day window and its
-- weekly fallback move with the same anchor, so the trend compares two equal
-- spans. A stale product (newest usable bucket older than 3 days, or none)
-- keeps the yesterday anchor; its 7d and 30d windows are withheld by the
-- final SELECT either way.
-- Mirrored by getVolumeWindowAnchorKey() in frontend/app/lib/marketPulse.ts.
-- Keep both sides in sync.
window_anchor AS (
  SELECT
    df.product_id,
    CASE WHEN df.newest_day_bucket >= current_date - 3
         THEN LEAST(df.newest_day_bucket - 1, current_date - 1)
         ELSE current_date - 1
    END AS anchor_day
  FROM day_freshness df
),
sales_agg AS (
  SELECT
    sh.product_id,

    SUM(sh.quantity_sold) FILTER (
      WHERE sh.granularity = 'day'
        AND sh.bucket_date BETWEEN wa.anchor_day - 6 AND wa.anchor_day
    ) AS units_sold_7d,
    COUNT(*) FILTER (
      WHERE sh.granularity = 'day' AND sh.quantity_sold IS NOT NULL
        AND sh.bucket_date BETWEEN wa.anchor_day - 6 AND wa.anchor_day
    ) AS days_7d,
    -- How many days should carry a quantity: every day from the product's
    -- first one (among the rows read here) or the window's start, whichever is
    -- later, to the window's end. Fewer means a hole, also on the first or the
    -- last day of the window.
    wa.anchor_day - GREATEST(wa.anchor_day - 6, MIN(sh.bucket_date) FILTER (
      WHERE sh.granularity = 'day' AND sh.quantity_sold IS NOT NULL
    )) + 1 AS span_7d,

    SUM(sh.quantity_sold) FILTER (
      WHERE sh.granularity = 'day'
        AND sh.bucket_date BETWEEN wa.anchor_day - 29 AND wa.anchor_day
    ) AS units_sold_30d,
    COUNT(*) FILTER (
      WHERE sh.granularity = 'day' AND sh.quantity_sold IS NOT NULL
        AND sh.bucket_date BETWEEN wa.anchor_day - 29 AND wa.anchor_day
    ) AS days_30d,
    wa.anchor_day - GREATEST(wa.anchor_day - 29, MIN(sh.bucket_date) FILTER (
      WHERE sh.granularity = 'day' AND sh.quantity_sold IS NOT NULL
    )) + 1 AS span_30d,

    SUM(sh.quantity_sold) FILTER (
      WHERE sh.granularity = 'day'
        AND sh.bucket_date BETWEEN wa.anchor_day - 59 AND wa.anchor_day - 30
    ) AS prior_30d_day,
    COUNT(*) FILTER (
      WHERE sh.granularity = 'day'
        AND sh.quantity_sold IS NOT NULL
        AND sh.bucket_date BETWEEN wa.anchor_day - 59 AND wa.anchor_day - 30
    ) AS prior_day_coverage,
    -- As span_7d: a hole anywhere in the prior window, its ends included.
    wa.anchor_day - 30 - GREATEST(wa.anchor_day - 59, MIN(sh.bucket_date) FILTER (
      WHERE sh.granularity = 'day' AND sh.quantity_sold IS NOT NULL
    )) + 1 AS prior_span,
    ROUND(SUM(sh.quantity_sold) FILTER (
      WHERE sh.granularity = 'week'
        AND sh.quantity_sold IS NOT NULL
        AND sh.bucket_date BETWEEN wa.anchor_day - 63 AND wa.anchor_day - 36
    ) * 30.0 / 28)::bigint AS prior_30d_week,
    -- The 28-day fallback range spans exactly four Monday buckets, and the
    -- sum above is scaled 30/28 on that basis. With one missing -- an
    -- interrupted annual backfill, a failed upsert, a null quantity --
    -- scaling anyway understates the trend denominator and inflates the
    -- trend, so the fallback is only usable when all four are present.
    COUNT(*) FILTER (
      WHERE sh.granularity = 'week'
        AND sh.quantity_sold IS NOT NULL
        AND sh.bucket_date BETWEEN wa.anchor_day - 63 AND wa.anchor_day - 36
    ) AS prior_week_buckets,

    SUM(sh.transaction_count) FILTER (
      WHERE sh.granularity = 'day'
        AND sh.bucket_date BETWEEN wa.anchor_day - 29 AND wa.anchor_day
    ) AS transaction_count_30d
  FROM public.product_sales_history sh
  JOIN window_anchor wa ON wa.product_id = sh.product_id
  -- The oldest bucket any window reads: the weekly fallback starts at
  -- anchor_day - 63, and anchor_day is at least current_date - 4.
  WHERE sh.bucket_date >= current_date - 67
  GROUP BY sh.product_id, wa.anchor_day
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
  -- A window reports only when it is fresh AND no day in it lacks a quantity
  -- (days before the product's first figure aside).
  CASE WHEN df.newest_day_bucket >= current_date - 3
        AND sa.days_7d > 0 AND sa.days_7d = sa.span_7d
       THEN sa.units_sold_7d END AS units_sold_7d,
  CASE WHEN df.newest_day_bucket >= current_date - 3
        AND sa.days_30d > 0 AND sa.days_30d = sa.span_30d
       THEN sa.units_sold_30d END AS units_sold_30d,
  -- The baseline of the volume trend, or NULL when there is nothing fair to
  -- compare with (see the header). Exact beats larger, but only when the
  -- daily record is both complete enough and unbroken; otherwise the scaled
  -- weekly estimate stands in. Mirrors getPriorUnitsSold30d().
  CASE
    WHEN sa.days_30d IS NULL OR sa.days_30d < 28 OR sa.days_30d <> sa.span_30d THEN NULL
    WHEN sa.prior_day_coverage >= 28
     AND sa.prior_day_coverage = sa.prior_span
     AND (ap.release_date IS NULL OR ap.release_date <= wa.anchor_day - 59)
      THEN sa.prior_30d_day
    WHEN sa.prior_week_buckets = 4
     AND (ap.release_date IS NULL OR ap.release_date <= wa.anchor_day - 63)
      THEN sa.prior_30d_week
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
LEFT JOIN window_anchor wa ON wa.product_id = ap.id
LEFT JOIN latest_listings ll ON ll.product_id = ap.id;
$$;

ALTER FUNCTION public.get_market_product_volume_metrics()
  SET search_path = public;
