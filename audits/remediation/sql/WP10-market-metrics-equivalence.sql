-- WP10 equivalence check for get_market_product_metrics (review finding F142).
--
-- Changes nothing in public. Creates five session-local functions in
-- pg_temp (dropped automatically when the connection closes) and compares,
-- on one snapshot:
--   old  = the body from migrations/20260506_market_performance_functions.sql
--   new  = the body from migrations/0028_bounded_market_metrics.sql
--   live = public.get_market_product_metrics() as deployed right now
-- "new" must equal "old with the anchor-age rule applied": every column
-- identical, except that return_7d .. return_365d become NULL when no price
-- row was recorded between (target date - tolerance) and the target date
-- (current_date - N). pg_temp.anchor_tolerance holds the tolerances.
-- Floats are compared with a relative tolerance of 1e-9, so a different
-- summation order in a parallel aggregate cannot report a false difference.
--
-- Run the WHOLE file in the Supabase SQL editor (select nothing first; the
-- editor runs only the selection when there is one) or with psql -f. The
-- editor shows only the last statement's result, which is why the final
-- SELECT is the last statement and there is no BEGIN/ROLLBACK. Do not run it
-- through a read-only connection (for example Supabase MCP in read-only
-- mode): CREATE FUNCTION pg_temp... fails there.
-- Expected result, one row:
--   old_vs_new_missing = 0 and old_vs_new_differing = 0, always;
--   returns_nulled_by_anchor_age and products_with_nulled_return: how many
--   returns (and products) the anchor-age rule blanks today; record them;
--   live_vs_new_differing = products_with_nulled_return before 0028 is
--   applied (live is still the old body) and 0 after it.
-- Slow: it runs the old body, 38 s per run on a local copy of production's
-- size (two runs, about 80 s, before 0028 is applied). If the editor times
-- out, use WP10-live-vs-new-readonly.sql, which needs only the live function.
-- Every anchor is relative to current_date, so old, new and live are all
-- computed inside this one statement on the same day.

CREATE OR REPLACE FUNCTION pg_temp.near(a double precision, b double precision)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $n$
  SELECT (a IS NULL AND b IS NULL)
      OR (a IS NOT NULL AND b IS NOT NULL
          AND abs(a - b) <= 1e-9 * greatest(1, abs(a), abs(b)))
$n$;

-- Days a return's anchor may be recorded before its target date. Must match
-- RETURN_ANCHOR_TOLERANCE_SHORT_DAYS (7) and RETURN_ANCHOR_TOLERANCE_LONG_DAYS
-- (14) in the header of migrations/0028_bounded_market_metrics.sql. NULL
-- means "no bound" (return_1d).
CREATE OR REPLACE FUNCTION pg_temp.anchor_tolerance(n integer)
RETURNS integer LANGUAGE sql IMMUTABLE AS $t$
  SELECT CASE WHEN n IN (7, 30) THEN 7 WHEN n IN (90, 180, 365) THEN 14 END
$t$;

-- The old return with the anchor-age rule applied: kept when some price row
-- of the product was recorded on a UTC date from (current_date - n - tolerance)
-- through current_date - n, NULL otherwise. Inside that range the newest row
-- is the old anchor itself, so a kept value cannot change.
CREATE OR REPLACE FUNCTION pg_temp.bounded(ret double precision, pid bigint, n integer)
RETURNS double precision LANGUAGE sql STABLE AS $b$
  SELECT CASE
    WHEN pg_temp.anchor_tolerance(n) IS NULL THEN ret
    WHEN EXISTS (
      SELECT 1 FROM public.product_price_history h
       WHERE h.product_id = pid
         AND h.recorded_at < current_date - n + 1
         AND h.recorded_at >= current_date - n - pg_temp.anchor_tolerance(n))
      THEN ret
  END
$b$;

CREATE OR REPLACE FUNCTION pg_temp.metrics_old()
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
LANGUAGE sql STABLE AS $old$
WITH active_products AS (
  SELECT p.id, p.usd_price
  FROM public.products p
  WHERE p.active = true
    AND p.usd_price IS NOT NULL
),
daily_history AS (
  SELECT DISTINCT ON (h.product_id, (h.recorded_at::date))
    h.product_id,
    h.recorded_at::date AS day,
    h.usd_price
  FROM public.product_price_history h
  JOIN active_products ap ON ap.id = h.product_id
  ORDER BY h.product_id, (h.recorded_at::date), h.recorded_at DESC
),
anchors AS (
  SELECT
    ap.id AS product_id,
    ap.usd_price AS current_price,
    (
      SELECT dh.usd_price
      FROM daily_history dh
      WHERE dh.product_id = ap.id
        AND dh.day <= current_date - 1
      ORDER BY dh.day DESC
      LIMIT 1
    ) AS price_1d,
    (
      SELECT dh.usd_price
      FROM daily_history dh
      WHERE dh.product_id = ap.id
        AND dh.day <= current_date - 7
      ORDER BY dh.day DESC
      LIMIT 1
    ) AS price_7d,
    (
      SELECT dh.usd_price
      FROM daily_history dh
      WHERE dh.product_id = ap.id
        AND dh.day <= current_date - 30
      ORDER BY dh.day DESC
      LIMIT 1
    ) AS price_30d,
    (
      SELECT dh.usd_price
      FROM daily_history dh
      WHERE dh.product_id = ap.id
        AND dh.day <= current_date - 90
      ORDER BY dh.day DESC
      LIMIT 1
    ) AS price_90d,
    (
      SELECT dh.usd_price
      FROM daily_history dh
      WHERE dh.product_id = ap.id
        AND dh.day <= current_date - 180
      ORDER BY dh.day DESC
      LIMIT 1
    ) AS price_180d,
    (
      SELECT dh.usd_price
      FROM daily_history dh
      WHERE dh.product_id = ap.id
        AND dh.day <= current_date - 365
      ORDER BY dh.day DESC
      LIMIT 1
    ) AS price_365d
  FROM active_products ap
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
$old$;

CREATE OR REPLACE FUNCTION pg_temp.metrics_new()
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
LANGUAGE sql STABLE AS $new$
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
$new$;

WITH o AS (SELECT * FROM pg_temp.metrics_old()),
     e AS (
       -- expected = old with the anchor-age rule applied
       SELECT o.product_id, o.current_price, o.return_1d,
              pg_temp.bounded(o.return_7d, o.product_id, 7) AS return_7d,
              pg_temp.bounded(o.return_30d, o.product_id, 30) AS return_30d,
              pg_temp.bounded(o.return_90d, o.product_id, 90) AS return_90d,
              pg_temp.bounded(o.return_180d, o.product_id, 180) AS return_180d,
              pg_temp.bounded(o.return_365d, o.product_id, 365) AS return_365d,
              o.volatility_90d, o.max_drawdown_365d, o.trend_90d, o.trend_365d,
              num_nonnulls(o.return_7d, o.return_30d, o.return_90d,
                           o.return_180d, o.return_365d) AS old_returns
       FROM o
     ),
     n AS (SELECT * FROM pg_temp.metrics_new()),
     l AS (SELECT * FROM public.get_market_product_metrics()),
     diff AS (
       SELECT
         e.product_id AS e_id, n.product_id AS n_id, l.product_id AS l_id,
         e.old_returns - num_nonnulls(e.return_7d, e.return_30d, e.return_90d,
                                      e.return_180d, e.return_365d) AS nulled,
         NOT (pg_temp.near(e.current_price, n.current_price)
          AND pg_temp.near(e.return_1d, n.return_1d)
          AND pg_temp.near(e.return_7d, n.return_7d)
          AND pg_temp.near(e.return_30d, n.return_30d)
          AND pg_temp.near(e.return_90d, n.return_90d)
          AND pg_temp.near(e.return_180d, n.return_180d)
          AND pg_temp.near(e.return_365d, n.return_365d)
          AND pg_temp.near(e.volatility_90d, n.volatility_90d)
          AND pg_temp.near(e.max_drawdown_365d, n.max_drawdown_365d)
          AND pg_temp.near(e.trend_90d, n.trend_90d)
          AND pg_temp.near(e.trend_365d, n.trend_365d)) AS old_new_differs,
         NOT (pg_temp.near(l.current_price, n.current_price)
          AND pg_temp.near(l.return_1d, n.return_1d)
          AND pg_temp.near(l.return_7d, n.return_7d)
          AND pg_temp.near(l.return_30d, n.return_30d)
          AND pg_temp.near(l.return_90d, n.return_90d)
          AND pg_temp.near(l.return_180d, n.return_180d)
          AND pg_temp.near(l.return_365d, n.return_365d)
          AND pg_temp.near(l.volatility_90d, n.volatility_90d)
          AND pg_temp.near(l.max_drawdown_365d, n.max_drawdown_365d)
          AND pg_temp.near(l.trend_90d, n.trend_90d)
          AND pg_temp.near(l.trend_365d, n.trend_365d)) AS live_new_differs
       FROM e
       FULL JOIN n ON n.product_id = e.product_id
       FULL JOIN l ON l.product_id = coalesce(e.product_id, n.product_id)
     )
SELECT
  count(*) AS products,
  count(*) FILTER (WHERE e_id IS NULL OR n_id IS NULL) AS old_vs_new_missing,
  count(*) FILTER (WHERE e_id IS NOT NULL AND n_id IS NOT NULL
                     AND old_new_differs) AS old_vs_new_differing,
  coalesce(sum(nulled), 0) AS returns_nulled_by_anchor_age,
  count(*) FILTER (WHERE nulled > 0) AS products_with_nulled_return,
  count(*) FILTER (WHERE l_id IS NULL OR n_id IS NULL
                     OR live_new_differs) AS live_vs_new_differing,
  current_date AS compared_on
FROM diff;
