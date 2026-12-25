-- Migration: a return never compares a price with itself, and the 1-year
-- drawdown covers the same year as the 1-year return.
--
-- 1. return_1d. The 1d anchor in get_market_product_returns (0028) was the
--    newest price before today. Until a product is visited today, that is the
--    very price products.usd_price came from, so the change was a flat 0.00%:
--    215 of 320 products at 08:00 UTC, though 212 of them had moved. And after
--    a missed day the "1 day" change spanned two or more. return_1d is now
--    today's price against yesterday's, and NULL (shown as "--") until today's
--    price exists or when yesterday has none.
--
-- 2. The other five returns had the same fault. A price counts as current for
--    14 days, so with a newest price of 8 to 14 days old the 7d anchor was that
--    price, and the page showed 7D 0.00%. Now a return is NULL unless a price
--    was recorded after the day it starts from, the rule getReturnPercent in
--    frontend/app/lib/marketMath.ts follows.
--
-- 3. max_drawdown_365d and trend_365d. Their window opened 366 days ago,
--    while return_365d starts from the newest price at least 365 days old, and
--    the chart on the site used a third start. They now start from
--    return_365d's anchor, which is what a 1Y range means everywhere on the
--    site (rangePoints in frontend/app/lib/marketMath.ts). Without an anchor
--    they start with the first price inside the year.
--
-- 4. volatility_90d and max_drawdown_365d of a product that was just added. One
--    price gave a drawdown of 0%, and two gave a volatility of 0% (the spread of
--    a single change), so a new product made its set look calmer and raised its
--    Invest Score. They are NULL until there are two prices and two changes, as
--    in maxDrawdownPercent and volatilityPercent in marketMath.ts.
--
-- Nothing else changes: the anchors of the five returns and trend_90d are
-- 0028's. get_market_product_summaries and get_set_analytics read
-- these two functions, so they follow without a new definition.
--
-- Cost: one more index probe per product and function, no sort. Measured on
-- production-size data (328 products, 169k prices, production's planner
-- settings), medians of two alternating runs, 0028 to this: returns 10 ms to
-- 11, metrics 82 to 85, summaries 14 to 18, set analytics 86 to 102; buffers per
-- call 6.1k to 7.2k, 12.1k to 14.1k, 7.3k to 8.3k and 13.2k to 15.3k.
--
-- Both RETURNS TABLE shapes are unchanged, so CREATE OR REPLACE keeps the
-- ACLs. It resets proconfig, so the search_path pins are re-applied.
--
-- Idempotent. The site works before and after it.
--
-- Verification:
--   python verify_migration.py migrations/0054_market_return_windows.sql
--   (run the printed SQL; expect every row OK)
--
--   -- Before applying, old against new on live data. Read only.
--   -- audits/remediation/sql/market-data-live-vs-new-readonly.sql
--
--   -- After applying: no change up to a price that is too old for it (expect 0).
--   SELECT count(*) FROM public.get_market_product_summaries()
--    WHERE (return_1d IS NOT NULL AND price_recorded_at < current_date)
--       OR (return_7d IS NOT NULL AND price_recorded_at < current_date - 6);

CREATE OR REPLACE FUNCTION public.get_market_product_returns()
RETURNS TABLE (
  product_id bigint,
  current_price double precision,
  return_1d double precision,
  return_7d double precision,
  return_30d double precision,
  return_90d double precision,
  return_180d double precision,
  return_365d double precision
)
LANGUAGE sql
STABLE
AS $$
-- Price N days ago = newest row recorded on or before UTC date
-- current_date - N, i.e. recorded_at < current_date - N + 1, and recorded no
-- earlier than current_date - N - tolerance (7 days for 7d and 30d, 14 days
-- for 90d, 180d and 365d; see the header). No row in that range = NULL
-- return. Nor is there one while the newest price is itself that old: it would
-- be compared with itself. Each LATERAL is one probe of (product_id,
-- recorded_at DESC).
WITH anchors AS (
  SELECT
    ap.id AS product_id,
    ap.usd_price AS current_price,
    a1.usd_price AS price_1d,
    a7.usd_price AS price_7d,
    a30.usd_price AS price_30d,
    a90.usd_price AS price_90d,
    a180.usd_price AS price_180d,
    a365.usd_price AS price_365d
  FROM public.products ap
  LEFT JOIN LATERAL (
    SELECT h.recorded_at FROM public.product_price_history h
    WHERE h.product_id = ap.id
    ORDER BY h.recorded_at DESC LIMIT 1
  ) newest ON true
  LEFT JOIN LATERAL (
    SELECT h.usd_price FROM public.product_price_history h
    WHERE h.product_id = ap.id AND h.recorded_at < current_date
      AND h.recorded_at >= current_date - 1
    ORDER BY h.recorded_at DESC LIMIT 1
  ) a1 ON newest.recorded_at >= current_date
  LEFT JOIN LATERAL (
    SELECT h.usd_price FROM public.product_price_history h
    WHERE h.product_id = ap.id AND h.recorded_at < current_date - 6
      AND h.recorded_at >= current_date - 14
    ORDER BY h.recorded_at DESC LIMIT 1
  ) a7 ON newest.recorded_at >= current_date - 6
  LEFT JOIN LATERAL (
    SELECT h.usd_price FROM public.product_price_history h
    WHERE h.product_id = ap.id AND h.recorded_at < current_date - 29
      AND h.recorded_at >= current_date - 37
    ORDER BY h.recorded_at DESC LIMIT 1
  ) a30 ON newest.recorded_at >= current_date - 29
  LEFT JOIN LATERAL (
    SELECT h.usd_price FROM public.product_price_history h
    WHERE h.product_id = ap.id AND h.recorded_at < current_date - 89
      AND h.recorded_at >= current_date - 104
    ORDER BY h.recorded_at DESC LIMIT 1
  ) a90 ON newest.recorded_at >= current_date - 89
  LEFT JOIN LATERAL (
    SELECT h.usd_price FROM public.product_price_history h
    WHERE h.product_id = ap.id AND h.recorded_at < current_date - 179
      AND h.recorded_at >= current_date - 194
    ORDER BY h.recorded_at DESC LIMIT 1
  ) a180 ON newest.recorded_at >= current_date - 179
  LEFT JOIN LATERAL (
    SELECT h.usd_price FROM public.product_price_history h
    WHERE h.product_id = ap.id AND h.recorded_at < current_date - 364
      AND h.recorded_at >= current_date - 379
    ORDER BY h.recorded_at DESC LIMIT 1
  ) a365 ON newest.recorded_at >= current_date - 364
  WHERE ap.active = true
    AND ap.usd_price IS NOT NULL
)
SELECT
  anchors.product_id,
  anchors.current_price,
  CASE WHEN anchors.price_1d > 0 THEN ((anchors.current_price - anchors.price_1d) / anchors.price_1d) * 100 END AS return_1d,
  CASE WHEN anchors.price_7d > 0 THEN ((anchors.current_price - anchors.price_7d) / anchors.price_7d) * 100 END AS return_7d,
  CASE WHEN anchors.price_30d > 0 THEN ((anchors.current_price - anchors.price_30d) / anchors.price_30d) * 100 END AS return_30d,
  CASE WHEN anchors.price_90d > 0 THEN ((anchors.current_price - anchors.price_90d) / anchors.price_90d) * 100 END AS return_90d,
  CASE WHEN anchors.price_180d > 0 THEN ((anchors.current_price - anchors.price_180d) / anchors.price_180d) * 100 END AS return_180d,
  CASE WHEN anchors.price_365d > 0 THEN ((anchors.current_price - anchors.price_365d) / anchors.price_365d) * 100 END AS return_365d
FROM anchors;
$$;

ALTER FUNCTION public.get_market_product_returns()
  SET search_path = public;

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
SELECT
  r.product_id,
  r.current_price,
  r.return_1d,
  r.return_7d,
  r.return_30d,
  r.return_90d,
  r.return_180d,
  r.return_365d,
  s90.volatility_90d,
  s365.max_drawdown_365d,
  s90.trend_90d,
  s365.trend_365d
FROM public.get_market_product_returns() r
-- One row per product per UTC day (product_price_history_product_day_uidx,
-- 0003), so recorded_at order is day order and nothing needs de-duplicating.
-- One product at a time keeps both reads in index order, without a sort.
CROSS JOIN LATERAL (
  SELECT
    CASE WHEN count(pct_change) >= 2 THEN stddev_pop(pct_change) END AS volatility_90d,
    CASE
      WHEN avg(y) = 0 THEN NULL
      ELSE (regr_slope(y, x) / avg(y)) * 100
    END AS trend_90d
  FROM (
    SELECT
      h.usd_price AS y,
      row_number() OVER w - 1 AS x,
      CASE
        WHEN lag(h.usd_price) OVER w > 0 THEN
          ((h.usd_price - lag(h.usd_price) OVER w) / lag(h.usd_price) OVER w) * 100
        ELSE NULL
      END AS pct_change
    FROM public.product_price_history h
    WHERE h.product_id = r.product_id
      AND h.recorded_at >= current_date - 90
    WINDOW w AS (ORDER BY h.recorded_at)
  ) days_90
) s90
CROSS JOIN LATERAL (
  SELECT
    CASE WHEN count(*) >= 2 THEN abs(min(
      CASE
        WHEN running_peak > 0 THEN ((y - running_peak) / running_peak) * 100
        ELSE NULL
      END
    )) END AS max_drawdown_365d,
    CASE
      WHEN avg(y) = 0 THEN NULL
      ELSE (regr_slope(y, x) / avg(y)) * 100
    END AS trend_365d
  FROM (
    SELECT
      h.usd_price AS y,
      row_number() OVER w - 1 AS x,
      max(h.usd_price) OVER w AS running_peak
    FROM public.product_price_history h
    WHERE h.product_id = r.product_id
      -- From the price the 1-year return starts from (return_365d's anchor),
      -- so a drawdown and the return beside it cover the same days. Without
      -- one, from the first price inside the year.
      AND h.recorded_at >= coalesce((
        SELECT a.recorded_at FROM public.product_price_history a
        WHERE a.product_id = r.product_id AND a.recorded_at < current_date - 364
          AND a.recorded_at >= current_date - 379
        ORDER BY a.recorded_at DESC LIMIT 1
      ), current_date - 364)
    WINDOW w AS (ORDER BY h.recorded_at ROWS UNBOUNDED PRECEDING)
  ) days_365
) s365;
$$;

ALTER FUNCTION public.get_market_product_metrics()
  SET search_path = public;
