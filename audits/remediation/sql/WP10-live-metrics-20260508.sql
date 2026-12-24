-- The get_market_product_metrics() that production ran before migration 0028:
-- applied on 2026-05-08 as "fix_market_metrics_performance" and never
-- committed. Read back with pg_get_functiondef on 2026-12-24.
--
-- NOT a migration, so do not number it or put it in migrations/. It is here
-- as the baseline 0028 is compared with (WP10-live-vs-new-readonly.sql), and
-- to undo 0028's metrics function, anchor-age rule included: put it in a new
-- numbered migration. get_market_product_summaries keeps the rule until it is
-- re-created from 0026 too, because after 0028 it reads
-- get_market_product_returns instead.

CREATE OR REPLACE FUNCTION public.get_market_product_metrics()
 RETURNS TABLE(product_id bigint, current_price double precision, return_1d double precision, return_7d double precision, return_30d double precision, return_90d double precision, return_180d double precision, return_365d double precision, volatility_90d double precision, max_drawdown_365d double precision, trend_90d double precision, trend_365d double precision)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
WITH active_products AS (
  SELECT p.id, p.usd_price
  FROM public.products p
  WHERE p.active = true
    AND p.usd_price IS NOT NULL
),
-- Anchor prices via LATERAL index seeks instead of correlated CTE scans
anchors AS (
  SELECT
    ap.id AS product_id,
    ap.usd_price AS current_price,
    p1d.usd_price AS price_1d,
    p7d.usd_price AS price_7d,
    p30d.usd_price AS price_30d,
    p90d.usd_price AS price_90d,
    p180d.usd_price AS price_180d,
    p365d.usd_price AS price_365d
  FROM active_products ap
  LEFT JOIN LATERAL (
    SELECT h.usd_price FROM public.product_price_history h
    WHERE h.product_id = ap.id AND h.recorded_at < current_date::timestamp
    ORDER BY h.recorded_at DESC LIMIT 1
  ) p1d ON true
  LEFT JOIN LATERAL (
    SELECT h.usd_price FROM public.product_price_history h
    WHERE h.product_id = ap.id AND h.recorded_at < (current_date - 6)::timestamp
    ORDER BY h.recorded_at DESC LIMIT 1
  ) p7d ON true
  LEFT JOIN LATERAL (
    SELECT h.usd_price FROM public.product_price_history h
    WHERE h.product_id = ap.id AND h.recorded_at < (current_date - 29)::timestamp
    ORDER BY h.recorded_at DESC LIMIT 1
  ) p30d ON true
  LEFT JOIN LATERAL (
    SELECT h.usd_price FROM public.product_price_history h
    WHERE h.product_id = ap.id AND h.recorded_at < (current_date - 89)::timestamp
    ORDER BY h.recorded_at DESC LIMIT 1
  ) p90d ON true
  LEFT JOIN LATERAL (
    SELECT h.usd_price FROM public.product_price_history h
    WHERE h.product_id = ap.id AND h.recorded_at < (current_date - 179)::timestamp
    ORDER BY h.recorded_at DESC LIMIT 1
  ) p180d ON true
  LEFT JOIN LATERAL (
    SELECT h.usd_price FROM public.product_price_history h
    WHERE h.product_id = ap.id AND h.recorded_at < (current_date - 364)::timestamp
    ORDER BY h.recorded_at DESC LIMIT 1
  ) p365d ON true
),
-- daily_history scoped to 366 days (only needed for volatility/drawdown/trend)
daily_history AS (
  SELECT DISTINCT ON (h.product_id, (h.recorded_at::date))
    h.product_id,
    h.recorded_at::date AS day,
    h.usd_price
  FROM public.product_price_history h
  JOIN active_products ap ON ap.id = h.product_id
  WHERE h.recorded_at >= (current_date - 366)::timestamp
  ORDER BY h.product_id, (h.recorded_at::date), h.recorded_at DESC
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
$function$;
