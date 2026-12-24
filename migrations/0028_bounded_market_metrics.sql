-- Migration: Bound the market metrics RPC and the age of its return anchors
-- (review finding F142; return-anchor rule from
-- audits/remediation/01-PRODUCT-DIRECTION.md section 9 item 5).
--
-- Return anchor tolerances: how many days before its target date
-- (current_date - N) a return's lookback price may be recorded. Older than
-- that, the return is NULL. WP25's product_daily_stats, its
-- RETURN_ANCHOR_WINDOWS constant and /methodology#returns use the same rule:
-- change all of them together.
--   RETURN_ANCHOR_TOLERANCE_SHORT_DAYS = 7    return_7d, return_30d
--   RETURN_ANCHOR_TOLERANCE_LONG_DAYS  = 14   return_90d, return_180d,
--                                             return_365d
-- return_1d has no tolerance here (unchanged).
--
-- get_market_product_metrics (last defined in
-- 20260506_market_performance_functions.sql) materialised every
-- product_price_history row ever written into the daily_history CTE, then ran
-- six correlated "latest row on or before day N" subqueries per active product
-- against that unindexed CTE. Cost grew with products x history rows. In
-- production get_market_product_summaries averaged 734-903 ms per call and hit
-- the 3 s anon statement_timeout (0009) about ten times a day. It runs once
-- per server cache entry per hour (get_market_product_summaries and
-- get_set_analytics both call it), on every uncached browser call from
-- /compare, /box-calculator and /portfolio, and whenever anyone with the
-- public key calls those RPCs directly.
--
-- Three changes:
--
--  1. The six anchors read product_price_history directly with LATERAL
--     "ORDER BY recorded_at DESC LIMIT 1" probes on the
--     (product_id, recorded_at DESC) index (idx_price_history_product_recorded,
--     0023). daily_history keeps one row per product per UTC date, so "the
--     newest daily row with day <= current_date - N" is exactly "the newest
--     raw row with recorded_at < current_date - N + 1": 1d uses
--     < current_date, 7d < current_date - 6, 30d < current_date - 29,
--     90d < current_date - 89, 180d < current_date - 179 and
--     365d < current_date - 364.
--
--  2. Anchor age (a deliberate behaviour change). Each anchor except 1d must
--     also be recorded on or after target date - tolerance:
--     7d  >= current_date - 14   (7 + 7)
--     30d >= current_date - 37   (30 + 7)
--     90d >= current_date - 104  (90 + 14)
--     180d >= current_date - 194 (180 + 14)
--     365d >= current_date - 379 (365 + 14)
--     Before this, a product with a 3-month hole in its history could report
--     a 30D return measured over 120 days. When a row falls inside the range
--     it is the same row the old function used, so that return is unchanged;
--     when none does, the return is now NULL (shown as "--").
--
--  3. daily_history now only feeds the 90/365-day window CTEs (volatility,
--     drawdown, trend), each of which already filters day >= current_date - 90
--     or - 365 BEFORE its window functions run. Bounding daily_history to
--     recorded_at >= current_date - 366 therefore removes only rows those CTEs
--     discarded anyway.
--
-- The RETURNS TABLE shape is identical, so CREATE OR REPLACE keeps the ACL
-- (Supabase bootstrap: PUBLIC, anon, authenticated, service_role). It does
-- reset proconfig, so the search_path pin from 0007/0009 is re-applied below.
-- The 0023 freshness gates live in get_market_product_summaries and
-- get_set_analytics, which are NOT touched: they keep gating these returns on
-- the newest recorded price exactly as before.
--
-- Idempotent.
--
-- Verification:
--   python verify_migration.py migrations/0028_bounded_market_metrics.sql
--   (run the printed SQL; expect one row, OK)
--
--   -- Old vs new output on the same snapshot, with the anchor-age rule
--   -- applied to the old output (expect old_vs_new_missing = 0 and
--   -- old_vs_new_differing = 0):
--   -- audits/remediation/sql/WP10-market-metrics-equivalence.sql
--
--   -- Cost (expect Execution Time well under 300 ms; the old body took
--   -- seconds on a year of history):
--   EXPLAIN (ANALYZE, BUFFERS) SELECT * FROM public.get_market_product_metrics();

CREATE OR REPLACE FUNCTION public.get_market_product_metrics()
RETURNS TABLE (
  product_id bigint,
  current_price double precision,
  return_1d double precision,
  return_7d double precision,
  return_30d double precision,
  return_90d double precision,
  return_180d double precision,
  return_365d double precision,
  volatility_90d double precision,
  max_drawdown_365d double precision,
  trend_90d double precision,
  trend_365d double precision
)
LANGUAGE sql
STABLE
AS $$
WITH active_products AS (
  SELECT p.id, p.usd_price
  FROM public.products p
  WHERE p.active = true
    AND p.usd_price IS NOT NULL
),
-- One row per product per UTC date (the newest of that date), last 366 days
-- only. Feeds the 90/365-day window CTEs below, which filter to
-- day >= current_date - 90 / - 365 before their window functions run.
daily_history AS (
  SELECT DISTINCT ON (h.product_id, (h.recorded_at::date))
    h.product_id,
    h.recorded_at::date AS day,
    h.usd_price
  FROM public.product_price_history h
  JOIN active_products ap ON ap.id = h.product_id
  WHERE h.recorded_at >= current_date - 366
  ORDER BY h.product_id, (h.recorded_at::date), h.recorded_at DESC
),
-- Price N days ago = newest row recorded on or before UTC date
-- current_date - N, i.e. recorded_at < current_date - N + 1, and recorded no
-- earlier than current_date - N - tolerance (7 days for 7d and 30d, 14 days
-- for 90d, 180d and 365d; see the header). No row in that range = NULL
-- return. Each LATERAL is one backward probe of (product_id, recorded_at DESC).
-- The 1d anchor has no lower bound.
anchors AS (
  SELECT
    ap.id AS product_id,
    ap.usd_price AS current_price,
    a1.usd_price AS price_1d,
    a7.usd_price AS price_7d,
    a30.usd_price AS price_30d,
    a90.usd_price AS price_90d,
    a180.usd_price AS price_180d,
    a365.usd_price AS price_365d
  FROM active_products ap
  LEFT JOIN LATERAL (
    SELECT h.usd_price FROM public.product_price_history h
    WHERE h.product_id = ap.id AND h.recorded_at < current_date
    ORDER BY h.recorded_at DESC LIMIT 1
  ) a1 ON true
  LEFT JOIN LATERAL (
    SELECT h.usd_price FROM public.product_price_history h
    WHERE h.product_id = ap.id AND h.recorded_at < current_date - 6
      AND h.recorded_at >= current_date - 14
    ORDER BY h.recorded_at DESC LIMIT 1
  ) a7 ON true
  LEFT JOIN LATERAL (
    SELECT h.usd_price FROM public.product_price_history h
    WHERE h.product_id = ap.id AND h.recorded_at < current_date - 29
      AND h.recorded_at >= current_date - 37
    ORDER BY h.recorded_at DESC LIMIT 1
  ) a30 ON true
  LEFT JOIN LATERAL (
    SELECT h.usd_price FROM public.product_price_history h
    WHERE h.product_id = ap.id AND h.recorded_at < current_date - 89
      AND h.recorded_at >= current_date - 104
    ORDER BY h.recorded_at DESC LIMIT 1
  ) a90 ON true
  LEFT JOIN LATERAL (
    SELECT h.usd_price FROM public.product_price_history h
    WHERE h.product_id = ap.id AND h.recorded_at < current_date - 179
      AND h.recorded_at >= current_date - 194
    ORDER BY h.recorded_at DESC LIMIT 1
  ) a180 ON true
  LEFT JOIN LATERAL (
    SELECT h.usd_price FROM public.product_price_history h
    WHERE h.product_id = ap.id AND h.recorded_at < current_date - 364
      AND h.recorded_at >= current_date - 379
    ORDER BY h.recorded_at DESC LIMIT 1
  ) a365 ON true
),
changes_90 AS (
  SELECT
    dh.product_id,
    CASE
      WHEN lag(dh.usd_price) OVER w > 0 THEN
        ((dh.usd_price - lag(dh.usd_price) OVER w) / lag(dh.usd_price) OVER w) * 100
      ELSE NULL
    END AS pct_change
  FROM daily_history dh
  WHERE dh.day >= current_date - 90
  WINDOW w AS (PARTITION BY dh.product_id ORDER BY dh.day)
),
volatility_90 AS (
  SELECT product_id, stddev_pop(pct_change) AS volatility_90d
  FROM changes_90
  WHERE pct_change IS NOT NULL
  GROUP BY product_id
),
drawdown_365_source AS (
  SELECT
    dh.product_id,
    dh.usd_price,
    max(dh.usd_price) OVER (
      PARTITION BY dh.product_id
      ORDER BY dh.day
      ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
    ) AS running_peak
  FROM daily_history dh
  WHERE dh.day >= current_date - 365
),
drawdown_365 AS (
  SELECT
    product_id,
    abs(min(
      CASE
        WHEN running_peak > 0 THEN ((usd_price - running_peak) / running_peak) * 100
        ELSE NULL
      END
    )) AS max_drawdown_365d
  FROM drawdown_365_source
  GROUP BY product_id
),
trend_90_source AS (
  SELECT
    dh.product_id,
    row_number() OVER (PARTITION BY dh.product_id ORDER BY dh.day) - 1 AS x,
    dh.usd_price AS y
  FROM daily_history dh
  WHERE dh.day >= current_date - 90
),
trend_90 AS (
  SELECT
    product_id,
    CASE
      WHEN avg(y) = 0 THEN NULL
      ELSE (regr_slope(y, x) / avg(y)) * 100
    END AS trend_90d
  FROM trend_90_source
  GROUP BY product_id
),
trend_365_source AS (
  SELECT
    dh.product_id,
    row_number() OVER (PARTITION BY dh.product_id ORDER BY dh.day) - 1 AS x,
    dh.usd_price AS y
  FROM daily_history dh
  WHERE dh.day >= current_date - 365
),
trend_365 AS (
  SELECT
    product_id,
    CASE
      WHEN avg(y) = 0 THEN NULL
      ELSE (regr_slope(y, x) / avg(y)) * 100
    END AS trend_365d
  FROM trend_365_source
  GROUP BY product_id
)
SELECT
  anchors.product_id,
  anchors.current_price,
  CASE WHEN anchors.price_1d > 0 THEN ((anchors.current_price - anchors.price_1d) / anchors.price_1d) * 100 END AS return_1d,
  CASE WHEN anchors.price_7d > 0 THEN ((anchors.current_price - anchors.price_7d) / anchors.price_7d) * 100 END AS return_7d,
  CASE WHEN anchors.price_30d > 0 THEN ((anchors.current_price - anchors.price_30d) / anchors.price_30d) * 100 END AS return_30d,
  CASE WHEN anchors.price_90d > 0 THEN ((anchors.current_price - anchors.price_90d) / anchors.price_90d) * 100 END AS return_90d,
  CASE WHEN anchors.price_180d > 0 THEN ((anchors.current_price - anchors.price_180d) / anchors.price_180d) * 100 END AS return_180d,
  CASE WHEN anchors.price_365d > 0 THEN ((anchors.current_price - anchors.price_365d) / anchors.price_365d) * 100 END AS return_365d,
  volatility_90.volatility_90d,
  drawdown_365.max_drawdown_365d,
  trend_90.trend_90d,
  trend_365.trend_365d
FROM anchors
LEFT JOIN volatility_90 ON volatility_90.product_id = anchors.product_id
LEFT JOIN drawdown_365 ON drawdown_365.product_id = anchors.product_id
LEFT JOIN trend_90 ON trend_90.product_id = anchors.product_id
LEFT JOIN trend_365 ON trend_365.product_id = anchors.product_id;
$$;

ALTER FUNCTION public.get_market_product_metrics()
  SET search_path = public;
