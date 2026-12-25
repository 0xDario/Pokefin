-- Migration: a missing return is left out of a set's scores, not counted as 0%.
--
-- get_set_analytics (0028) computed momentum_score as fixed weights times
-- coalesce(avg(return), 0). A set too young for a 90-day or 1-year return got
-- 0% for it: Delta Reign's only return was -1.39%, and its momentum showed
-- -0.42%. invest_score did the same with z-scores, where a 0 means "exactly
-- the market average". Both now leave the missing figures out and scale the
-- other weights up to make up for them. A set that has every figure keeps its
-- momentum exactly.
--
-- invest_score and rank of the other sets still move a little when 0054 is
-- applied with this, because 0054 shifts the start of the 1-year drawdown and
-- trend by a day.
--
-- Everything else is 0028's text, including the freshness gate and the rule
-- that a set without any return gets no score and no rank. Same RETURNS TABLE,
-- so CREATE OR REPLACE keeps the ACL; the search_path pin is re-applied. The
-- TypeScript stand-in (fetchSetAnalyticsFallback in
-- frontend/app/lib/serverMarketData.ts) uses the same rule.
--
-- Cost: unchanged. The scores are worked out over about 70 set rows.
-- Measured as in 0054, medians: 108 ms before, 109 ms after.
--
-- Idempotent. The site works before and after it, in any order with 0054.
--
-- Verification:
--   python verify_migration.py migrations/0055_set_scores_without_missing_returns.sql
--   (run the printed SQL; expect one row, OK)
--
--   -- Before applying, old against new on live data. Read only.
--   -- audits/remediation/sql/market-data-live-vs-new-readonly.sql
--
--   -- After applying: a set's momentum lies between its lowest and its
--   -- highest average return (expect 0 rows).
--   SELECT name, avg30, avg90, avg365, momentum_score
--     FROM public.get_set_analytics()
--    WHERE momentum_score < least(avg30, avg90, avg365) - 1e-9
--       OR momentum_score > greatest(avg30, avg90, avg365) + 1e-9;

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
    -- Weighted average of the returns the set has. A missing one is left out
    -- of the sum and of the weights (0055); NULL when there is none.
    (coalesce(avg(return_90d) * 0.5, 0)
      + coalesce(avg(return_30d) * 0.3, 0)
      + coalesce(avg(return_365d) * 0.2, 0))
    / nullif(
        CASE WHEN count(return_90d) > 0 THEN 0.5 ELSE 0 END
      + CASE WHEN count(return_30d) > 0 THEN 0.3 ELSE 0 END
      + CASE WHEN count(return_365d) > 0 THEN 0.2 ELSE 0 END, 0) AS momentum_score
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
    -- Weighted sum of z-scores. A metric the set does not have is left out and
    -- the other weights are scaled up to make up for it (0055). Taken as 0 it
    -- would mean "exactly market average".
    --
    -- A set with no current prices at all has no return, consistency or
    -- momentum data left after the gate above. Score it NULL rather than on
    -- the two ungated series metrics alone, on the same condition
    -- momentum_score uses. NULLS LAST only moves it to the bottom of the
    -- ordering; the rank itself is nulled below, or the set still gets a
    -- number and "unranked" remains a claim the output does not make.
    CASE WHEN ss.avg30 IS NOT NULL OR ss.avg90 IS NOT NULL OR ss.avg365 IS NOT NULL
         THEN w.score END AS invest_score
  FROM set_stats ss
  CROSS JOIN metric_stats ms
  CROSS JOIN LATERAL (
    SELECT
      sum(t.weight * coalesce((t.value - t.mean) / nullif(t.std, 0), 0))
        * sum(abs(t.weight))
        / sum(abs(t.weight)) FILTER (WHERE t.value IS NOT NULL) AS score
    FROM (VALUES
      (ss.avg30, ms.avg30_mean, ms.avg30_std, 0.2::double precision),
      (ss.avg90, ms.avg90_mean, ms.avg90_std, 0.4),
      (ss.avg365, ms.avg365_mean, ms.avg365_std, 0.2),
      (ss.consistency90, ms.consistency90_mean, ms.consistency90_std, 0.15),
      (ss.consistency365, ms.consistency365_mean, ms.consistency365_std, 0.1),
      (ss.trend90, ms.trend90_mean, ms.trend90_std, 0.1),
      (ss.trend365, ms.trend365_mean, ms.trend365_std, 0.05),
      (ss.volatility90, ms.volatility90_mean, ms.volatility90_std, -0.2),
      (ss.max_drawdown365, ms.max_drawdown365_mean, ms.max_drawdown365_std, -0.15)
    ) AS t(value, mean, std, weight)
  ) w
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
