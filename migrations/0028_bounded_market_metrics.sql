-- Migration: Make the market RPCs cheap, and bound the age of their return
-- anchors (review finding F142; return-anchor rule from
-- audits/remediation/01-PRODUCT-DIRECTION.md section 9 item 5).
--
-- What this replaces. Production does NOT run the get_market_product_metrics
-- in 20260506_market_performance_functions.sql. It runs a rewrite applied on
-- 2026-05-08 (fix_market_metrics_performance) that was never committed; its
-- text is in audits/remediation/sql/WP10-live-metrics-20260508.sql. That body
-- already reads its six anchors with index probes and one year of history.
-- get_market_product_summaries (0026) and get_set_analytics (0023) are live as
-- committed. Each call still took about 1.2 s in production, and the anon role
-- is cancelled at 3 s (0009), so a few at once failed.
--
-- Where the time went, and what changes:
--
--  1. get_market_product_summaries returns none of the volatility, drawdown
--     or trend columns, but computed them for every product on every call. The
--     six returns move to get_market_product_returns(), which summaries calls
--     directly. get_market_product_metrics() calls it too, so there is one
--     copy of the anchors.
--  2. The year of history was sorted for DISTINCT ON (one row per product per
--     UTC day) and again for each window function, on disk. The unique index
--     product_price_history_product_day_uidx (0003) already guarantees one
--     row per day, so each product is now read in index order: once for the
--     90-day figures, once for the 366-day ones, no sort.
--  3. summaries and set analytics found each product's newest price with
--     DISTINCT ON over the whole history table. That is now one index probe
--     per product, so it no longer grows with history.
--  4. An index on (product_id, recorded_at DESC, usd_price) answers all of the
--     above without visiting the table. The older index on
--     (product_id, recorded_at DESC) is left alone: production has it under a
--     name that is not in these files.
--
-- Output. Apart from the anchor-age rule below, every column equals the live
-- functions' (floats to 1e-9), including the live window of current_date - 366
-- for max_drawdown_365d and trend_365d. (20260506 used current_date - 365.)
--
-- Return anchor tolerances: how many days before its target date
-- (current_date - N) a return's lookback price may be recorded. Older than
-- that, the return is NULL (shown as "--"). Before this, a product with a
-- 3-month hole in its history could report a 30D return measured over 120
-- days. WP25's product_daily_stats, its RETURN_ANCHOR_WINDOWS constant and
-- /methodology#returns use the same rule: change all of them together.
--   RETURN_ANCHOR_TOLERANCE_SHORT_DAYS = 7    return_7d, return_30d
--   RETURN_ANCHOR_TOLERANCE_LONG_DAYS  = 14   return_90d, return_180d,
--                                             return_365d
-- so the lower bounds are 7 + 7 = 14, 30 + 7 = 37, 90 + 14 = 104,
-- 180 + 14 = 194 and 365 + 14 = 379 days ago. return_1d has no tolerance
-- (unchanged). When a row falls inside the range it is the row the old
-- function used, so that return is unchanged.
--
-- All four RETURNS TABLE shapes are unchanged, so CREATE OR REPLACE keeps the
-- ACLs. It resets proconfig, so each search_path pin (0007/0009) is
-- re-applied. get_market_product_returns() is new and gets the ACL of its
-- callers: they are SECURITY INVOKER, so anon must be able to execute it.
-- The CREATE INDEX blocks writes to product_price_history for about a second.
--
-- Cost, live body to this one, median ms and buffers per call (328 products,
-- 169k prices, production's planner settings): summaries 220 to 9 (290k to 8k),
-- set analytics 249 to 61 (291k to 11k), metrics 192 to 60 (123k to 10k).
--
-- Idempotent.
--
-- Verification:
--   python verify_migration.py migrations/0028_bounded_market_metrics.sql
--   (run the printed SQL; expect every row OK)
--
--   -- Before and after applying: same output as the live functions, apart
--   -- from the anchor-age rule. Read only.
--   -- audits/remediation/sql/WP10-live-vs-new-readonly.sql
--
--   -- Cost. Expect no Sort on product_price_history rows and Index Only Scans
--   -- on product_price_history_product_recorded_price_idx. Many "Heap
--   -- Fetches" mean the table needs VACUUM.
--   EXPLAIN (ANALYZE, BUFFERS) SELECT * FROM public.get_set_analytics();

CREATE INDEX IF NOT EXISTS product_price_history_product_recorded_price_idx
  ON public.product_price_history (product_id, recorded_at DESC, usd_price);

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
-- return. Each LATERAL is one probe of (product_id, recorded_at DESC). The 1d
-- anchor has no lower bound.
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

GRANT EXECUTE ON FUNCTION public.get_market_product_returns()
  TO PUBLIC, anon, authenticated, service_role;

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
    stddev_pop(pct_change) AS volatility_90d,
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
    abs(min(
      CASE
        WHEN running_peak > 0 THEN ((y - running_peak) / running_peak) * 100
        ELSE NULL
      END
    )) AS max_drawdown_365d,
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
      AND h.recorded_at >= current_date - 366
    WINDOW w AS (ORDER BY h.recorded_at ROWS UNBOUNDED PRECEDING)
  ) days_366
) s365;
$$;

ALTER FUNCTION public.get_market_product_metrics()
  SET search_path = public;

CREATE OR REPLACE FUNCTION public.get_market_product_summaries()
RETURNS TABLE (
  id bigint,
  usd_price double precision,
  url text,
  last_updated timestamp without time zone,
  variant text,
  image_url text,
  sku text,
  set_id bigint,
  set_name text,
  set_code text,
  set_release_date date,
  set_expansion_type character varying,
  generation_id bigint,
  generation_name text,
  product_type_id bigint,
  product_type_name text,
  product_type_label text,
  return_1d double precision,
  return_7d double precision,
  return_30d double precision,
  return_90d double precision,
  return_180d double precision,
  return_365d double precision,
  price_recorded_at timestamp without time zone,
  set_era_number text
)
LANGUAGE sql
STABLE
AS $$
-- Same output as 0026; see 0023 for the freshness gate's reasoning. Only the
-- two reads changed (0028): the returns come from get_market_product_returns,
-- and the newest recorded price is one index probe per product (lp).
SELECT
  p.id,
  -- 14 = PRICE_STALENESS_TOLERANCE_DAYS in frontend/app/lib/marketPulse.ts.
  CASE WHEN lp.recorded_at >= current_date - 14
        AND p.usd_price IS NOT DISTINCT FROM lp.usd_price
       THEN p.usd_price END AS usd_price,
  p.url,
  p.last_updated,
  p.variant,
  p.image_url,
  p.sku,
  s.id AS set_id,
  s.name AS set_name,
  s.code AS set_code,
  s.release_date AS set_release_date,
  s.expansion_type AS set_expansion_type,
  g.id AS generation_id,
  g.name AS generation_name,
  pt.id AS product_type_id,
  pt.name AS product_type_name,
  pt.label AS product_type_label,
  CASE WHEN lp.recorded_at >= current_date - 14
        AND p.usd_price IS NOT DISTINCT FROM lp.usd_price
       THEN metrics.return_1d END AS return_1d,
  CASE WHEN lp.recorded_at >= current_date - 14
        AND p.usd_price IS NOT DISTINCT FROM lp.usd_price
       THEN metrics.return_7d END AS return_7d,
  CASE WHEN lp.recorded_at >= current_date - 14
        AND p.usd_price IS NOT DISTINCT FROM lp.usd_price
       THEN metrics.return_30d END AS return_30d,
  CASE WHEN lp.recorded_at >= current_date - 14
        AND p.usd_price IS NOT DISTINCT FROM lp.usd_price
       THEN metrics.return_90d END AS return_90d,
  CASE WHEN lp.recorded_at >= current_date - 14
        AND p.usd_price IS NOT DISTINCT FROM lp.usd_price
       THEN metrics.return_180d END AS return_180d,
  CASE WHEN lp.recorded_at >= current_date - 14
        AND p.usd_price IS NOT DISTINCT FROM lp.usd_price
       THEN metrics.return_365d END AS return_365d,
  lp.recorded_at AS price_recorded_at,
  s.era_number AS set_era_number
FROM public.products p
LEFT JOIN public.sets s ON s.id = p.set_id
LEFT JOIN public.generations g ON g.id = s.generation_id
LEFT JOIN public.product_types pt ON pt.id = p.product_type_id
LEFT JOIN public.get_market_product_returns() metrics ON metrics.product_id = p.id
LEFT JOIN LATERAL (
  SELECT h.recorded_at, h.usd_price
  FROM public.product_price_history h
  WHERE h.product_id = p.id
  ORDER BY h.recorded_at DESC
  LIMIT 1
) lp ON true
WHERE p.active = true
ORDER BY p.last_updated DESC, p.id ASC;
$$;

ALTER FUNCTION public.get_market_product_summaries()
  SET search_path = public;

CREATE OR REPLACE FUNCTION public.get_set_analytics()
RETURNS TABLE (
  key text,
  name text,
  code text,
  generation text,
  release_date date,
  days_since_release integer,
  product_count integer,
  avg30 double precision,
  avg90 double precision,
  avg365 double precision,
  median30 double precision,
  median90 double precision,
  median365 double precision,
  consistency90 double precision,
  consistency365 double precision,
  volatility90 double precision,
  max_drawdown365 double precision,
  trend90 double precision,
  trend365 double precision,
  price_per_day double precision,
  momentum_score double precision,
  invest_score double precision,
  rank bigint
)
LANGUAGE sql
STABLE
AS $$
-- 14 = PRICE_STALENESS_TOLERANCE_DAYS in frontend/app/lib/marketPulse.ts.
-- Products with a price row inside the tolerance WHOSE VALUE the products
-- table still agrees with. The match matters for the same reason it does in
-- get_market_product_summaries: main.py writes the history row and the
-- products row as two independent statements, so a failed update leaves the
-- cached price behind its own timestamp. Withholding on a disagreement keeps
-- both functions from publishing a value whose date belongs to a different
-- one, and keeps them agreeing with each other.
-- One index probe per product (0028), reused by both gates below.
WITH fresh_price AS (
  SELECT fp.id AS product_id
  FROM public.products fp
  JOIN LATERAL (
    SELECT h.recorded_at, h.usd_price
    FROM public.product_price_history h
    WHERE h.product_id = fp.id
    ORDER BY h.recorded_at DESC
    LIMIT 1
  ) lp ON true
  WHERE lp.recorded_at >= current_date - 14
    AND fp.usd_price IS NOT DISTINCT FROM lp.usd_price
),
product_stats AS (
  SELECT
    p.id,
    s.name,
    s.code,
    g.name AS generation,
    s.release_date,
    -- Returns are gated on freshness because get_market_product_metrics
    -- anchors every one of them on products.usd_price, which is
    -- last-write-wins and never cleared. For a product whose SKU has gone
    -- dead, that frozen value also becomes its own 30/90/365-day anchor, so
    -- the function reports a flat 0.00% — and averaging a fabricated zero into
    -- set momentum and the investment ranking is what this migration exists to
    -- stop. Volatility, drawdown and trend are NOT gated: those are computed
    -- from the recorded daily series alone and stay true descriptions of it.
    CASE WHEN fp.product_id IS NOT NULL THEN metrics.return_30d END AS return_30d,
    CASE WHEN fp.product_id IS NOT NULL THEN metrics.return_90d END AS return_90d,
    CASE WHEN fp.product_id IS NOT NULL THEN metrics.return_365d END AS return_365d,
    metrics.volatility_90d,
    metrics.max_drawdown_365d,
    metrics.trend_90d,
    metrics.trend_365d,
    CASE
      WHEN s.release_date IS NOT NULL
        AND p.usd_price IS NOT NULL
        AND p.usd_price > 0
        AND current_date > s.release_date
        -- A product whose SKU stops returning history keeps its last price
        -- forever; averaging that into the set's price/day publishes a
        -- months-old number as today's.
        AND fp.product_id IS NOT NULL
      THEN p.usd_price / GREATEST((current_date - s.release_date), 1)
      ELSE NULL
    END AS price_per_day
  FROM public.products p
  JOIN public.sets s ON s.id = p.set_id
  LEFT JOIN public.generations g ON g.id = s.generation_id
  LEFT JOIN public.get_market_product_metrics() metrics ON metrics.product_id = p.id
  LEFT JOIN fresh_price fp ON fp.product_id = p.id
  WHERE p.active = true
),
set_stats AS (
  SELECT
    concat(coalesce(code, 'unknown'), ':', coalesce(name, 'Unknown Set')) AS key,
    name,
    code,
    coalesce(generation, 'Unknown') AS generation,
    release_date,
    CASE
      WHEN release_date IS NULL THEN NULL
      ELSE GREATEST((current_date - release_date), 0)
    END::integer AS days_since_release,
    count(*)::integer AS product_count,
    avg(return_30d) AS avg30,
    avg(return_90d) AS avg90,
    avg(return_365d) AS avg365,
    percentile_cont(0.5) WITHIN GROUP (ORDER BY return_30d) AS median30,
    percentile_cont(0.5) WITHIN GROUP (ORDER BY return_90d) AS median90,
    percentile_cont(0.5) WITHIN GROUP (ORDER BY return_365d) AS median365,
    avg(CASE WHEN return_90d IS NULL THEN NULL WHEN return_90d > 0 THEN 100.0 ELSE 0.0 END) AS consistency90,
    avg(CASE WHEN return_365d IS NULL THEN NULL WHEN return_365d > 0 THEN 100.0 ELSE 0.0 END) AS consistency365,
    avg(volatility_90d) AS volatility90,
    avg(max_drawdown_365d) AS max_drawdown365,
    avg(trend_90d) AS trend90,
    avg(trend_365d) AS trend365,
    avg(price_per_day) AS price_per_day,
    CASE
      WHEN avg(return_90d) IS NOT NULL OR avg(return_30d) IS NOT NULL OR avg(return_365d) IS NOT NULL
      THEN coalesce(avg(return_90d), 0) * 0.5
         + coalesce(avg(return_30d), 0) * 0.3
         + coalesce(avg(return_365d), 0) * 0.2
      ELSE NULL
    END AS momentum_score
  FROM product_stats
  GROUP BY name, code, generation, release_date
),
metric_stats AS (
  SELECT
    avg(avg30) AS avg30_mean,
    stddev_pop(avg30) AS avg30_std,
    avg(avg90) AS avg90_mean,
    stddev_pop(avg90) AS avg90_std,
    avg(avg365) AS avg365_mean,
    stddev_pop(avg365) AS avg365_std,
    avg(consistency90) AS consistency90_mean,
    stddev_pop(consistency90) AS consistency90_std,
    avg(consistency365) AS consistency365_mean,
    stddev_pop(consistency365) AS consistency365_std,
    avg(trend90) AS trend90_mean,
    stddev_pop(trend90) AS trend90_std,
    avg(trend365) AS trend365_mean,
    stddev_pop(trend365) AS trend365_std,
    avg(volatility90) AS volatility90_mean,
    stddev_pop(volatility90) AS volatility90_std,
    avg(max_drawdown365) AS max_drawdown365_mean,
    stddev_pop(max_drawdown365) AS max_drawdown365_std
  FROM set_stats
),
scored AS (
  SELECT
    ss.*,
    -- A set with no current prices at all has no return, consistency or
    -- momentum data left after the gate above. Every one of those z-score
    -- terms then COALESCEs to 0 — "exactly market average" — and the set is
    -- scored and ranked on the strength of the two ungated series metrics
    -- alone. Score it NULL instead, on the same condition momentum_score
    -- already uses. NULLS LAST only moves it to the bottom of the ordering —
    -- the rank itself is nulled below, or the set still gets a number and
    -- "unranked" remains a claim the output does not make.
    CASE WHEN ss.avg30 IS NULL AND ss.avg90 IS NULL AND ss.avg365 IS NULL
         THEN NULL
    ELSE (
      COALESCE(CASE WHEN ms.avg30_std IS NULL OR ms.avg30_std = 0 OR ss.avg30 IS NULL THEN 0 ELSE ((ss.avg30 - ms.avg30_mean) / ms.avg30_std) * 0.2 END, 0)
      + COALESCE(CASE WHEN ms.avg90_std IS NULL OR ms.avg90_std = 0 OR ss.avg90 IS NULL THEN 0 ELSE ((ss.avg90 - ms.avg90_mean) / ms.avg90_std) * 0.4 END, 0)
      + COALESCE(CASE WHEN ms.avg365_std IS NULL OR ms.avg365_std = 0 OR ss.avg365 IS NULL THEN 0 ELSE ((ss.avg365 - ms.avg365_mean) / ms.avg365_std) * 0.2 END, 0)
      + COALESCE(CASE WHEN ms.consistency90_std IS NULL OR ms.consistency90_std = 0 OR ss.consistency90 IS NULL THEN 0 ELSE ((ss.consistency90 - ms.consistency90_mean) / ms.consistency90_std) * 0.15 END, 0)
      + COALESCE(CASE WHEN ms.consistency365_std IS NULL OR ms.consistency365_std = 0 OR ss.consistency365 IS NULL THEN 0 ELSE ((ss.consistency365 - ms.consistency365_mean) / ms.consistency365_std) * 0.1 END, 0)
      + COALESCE(CASE WHEN ms.trend90_std IS NULL OR ms.trend90_std = 0 OR ss.trend90 IS NULL THEN 0 ELSE ((ss.trend90 - ms.trend90_mean) / ms.trend90_std) * 0.1 END, 0)
      + COALESCE(CASE WHEN ms.trend365_std IS NULL OR ms.trend365_std = 0 OR ss.trend365 IS NULL THEN 0 ELSE ((ss.trend365 - ms.trend365_mean) / ms.trend365_std) * 0.05 END, 0)
      + COALESCE(CASE WHEN ms.volatility90_std IS NULL OR ms.volatility90_std = 0 OR ss.volatility90 IS NULL THEN 0 ELSE ((ss.volatility90 - ms.volatility90_mean) / ms.volatility90_std) * -0.2 END, 0)
      + COALESCE(CASE WHEN ms.max_drawdown365_std IS NULL OR ms.max_drawdown365_std = 0 OR ss.max_drawdown365 IS NULL THEN 0 ELSE ((ss.max_drawdown365 - ms.max_drawdown365_mean) / ms.max_drawdown365_std) * -0.15 END, 0)
    ) END AS invest_score
  FROM set_stats ss
  CROSS JOIN metric_stats ms
),
ranked AS (
  SELECT
    scored.*,
    -- No score, no rank. row_number() numbers every row it sees, so without
    -- this an unscored set still lands with a rank the stats page prints —
    -- and its "top sets" slice would include it whenever fewer than ten sets
    -- are scored. The frontend already renders a null rank as "--".
    CASE WHEN scored.invest_score IS NULL THEN NULL
         ELSE row_number() OVER (ORDER BY scored.invest_score DESC NULLS LAST,
                                          scored.name ASC)
    END AS rank
  FROM scored
)
SELECT
  key,
  name,
  code,
  generation,
  release_date,
  days_since_release,
  product_count,
  avg30,
  avg90,
  avg365,
  median30,
  median90,
  median365,
  consistency90,
  consistency365,
  volatility90,
  max_drawdown365,
  trend90,
  trend365,
  price_per_day,
  momentum_score,
  invest_score,
  rank
FROM ranked
-- NULLS LAST is the default for ASC, but stated explicitly: an unranked set
-- sorting last is the point of the CASE above, not an incidental default.
ORDER BY rank ASC NULLS LAST, name ASC;
$$;

ALTER FUNCTION public.get_set_analytics()
  SET search_path = public;
