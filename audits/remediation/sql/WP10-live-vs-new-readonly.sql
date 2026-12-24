-- WP10 live-versus-new check for migrations 0027 and 0028, READ ONLY.
--
-- One SELECT: it creates nothing and works on a read-only connection. It runs
-- the four functions deployed right now (live_*) and the bodies from
-- migrations/0027 and 0028 (new_*, pasted inline; tests/
-- test_wp10_market_rpc_bounds.py fails if they drift apart) on one snapshot
-- and compares them row by row.
--
-- "Live" is whatever pg_proc holds. For get_market_product_metrics that is
-- NOT the text of 20260506_market_performance_functions.sql: production runs
-- the 2026-05-08 rewrite saved in WP10-live-metrics-20260508.sql.
--
-- psql: wrap it so nothing can be written, whatever the script contains:
--   BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
--   \i audits/remediation/sql/WP10-live-vs-new-readonly.sql
--   ROLLBACK;
-- Supabase SQL editor or MCP: run the file on its own. They show only the last
-- statement's result, so a trailing ROLLBACK would hide the row.
--
-- Expect one row. Before AND after applying 0027 and 0028, every *_missing,
-- *_unexplained and *_differing column is 0. If one is not, stop: the live
-- function is not the one these migrations were written against. Compare
-- pg_get_functiondef with WP10-live-metrics-20260508.sql.
--   returns_blanked, products_blanked  what the anchor-age rule turns to NULL
--                                      (0 after applying)
--   visible_returns_blanked            the part of it the site shows today;
--                                      the 0023 freshness gate already hides
--                                      the rest (0 after applying)
-- A blanked return is "return_7d .. return_365d became NULL and no price was
-- recorded between (target date - tolerance) and the target date". A set
-- column counts as explained only if it is computed from returns and a visible
-- return of that set was blanked. invest_score and rank compare every set with
-- the average set, so any visible blanked return explains those two.
--
-- Floats are compared with a relative tolerance of 1e-9.

WITH live_metrics AS MATERIALIZED (
  SELECT * FROM public.get_market_product_metrics()
),
live_summaries AS MATERIALIZED (
  SELECT * FROM public.get_market_product_summaries()
),
live_sets AS MATERIALIZED (
  SELECT * FROM public.get_set_analytics()
),
live_volume AS MATERIALIZED (
  SELECT * FROM public.get_market_product_volume_metrics()
),
-- migrations/0028_bounded_market_metrics.sql, get_market_product_returns
new_returns AS MATERIALIZED (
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
  FROM anchors
),
-- migrations/0028_bounded_market_metrics.sql, get_market_product_metrics
new_metrics AS MATERIALIZED (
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
  FROM new_returns r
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
  ) s365
),
-- migrations/0028_bounded_market_metrics.sql, get_market_product_summaries
new_summaries AS MATERIALIZED (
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
  LEFT JOIN new_returns metrics ON metrics.product_id = p.id
  LEFT JOIN LATERAL (
    SELECT h.recorded_at, h.usd_price
    FROM public.product_price_history h
    WHERE h.product_id = p.id
    ORDER BY h.recorded_at DESC
    LIMIT 1
  ) lp ON true
  WHERE p.active = true
  ORDER BY p.last_updated DESC, p.id ASC
),
-- migrations/0028_bounded_market_metrics.sql, get_set_analytics
new_sets AS MATERIALIZED (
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
    LEFT JOIN new_metrics metrics ON metrics.product_id = p.id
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
  ORDER BY rank ASC NULLS LAST, name ASC
),
-- migrations/0027_bounded_volume_metrics.sql, get_market_product_volume_metrics
new_volume AS MATERIALIZED (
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
  LEFT JOIN latest_listings ll ON ll.product_id = ap.id
),
-- One row per product and metric. n and tolerance are set only for the five
-- returns the anchor-age rule covers.
metric_cells AS (
  SELECT
    coalesce(l.product_id, w.product_id) AS product_id,
    l.product_id IS NULL OR w.product_id IS NULL AS missing,
    c.n, c.tolerance, c.new_value,
    NOT ((c.old_value IS NULL AND c.new_value IS NULL)
      OR (c.old_value IS NOT NULL AND c.new_value IS NOT NULL
          AND abs(c.old_value - c.new_value)
              <= 1e-9 * greatest(1, abs(c.old_value), abs(c.new_value)))) AS differs
  FROM live_metrics l
  FULL JOIN new_metrics w ON w.product_id = l.product_id
  CROSS JOIN LATERAL (VALUES
    (NULL::integer, NULL::integer, l.current_price, w.current_price),
    (NULL, NULL, l.return_1d, w.return_1d),
    (7, 7, l.return_7d, w.return_7d),
    (30, 7, l.return_30d, w.return_30d),
    (90, 14, l.return_90d, w.return_90d),
    (180, 14, l.return_180d, w.return_180d),
    (365, 14, l.return_365d, w.return_365d),
    (NULL, NULL, l.volatility_90d, w.volatility_90d),
    (NULL, NULL, l.max_drawdown_365d, w.max_drawdown_365d),
    (NULL, NULL, l.trend_90d, w.trend_90d),
    (NULL, NULL, l.trend_365d, w.trend_365d)
  ) AS c(n, tolerance, old_value, new_value)
),
judged AS (
  SELECT
    mc.*,
    mc.differs AND mc.n IS NOT NULL AND mc.new_value IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM public.product_price_history h
        WHERE h.product_id = mc.product_id
          AND h.recorded_at < current_date - mc.n + 1
          AND h.recorded_at >= current_date - mc.n - mc.tolerance
      ) AS blanked
  FROM metric_cells mc
),
-- One row per product and changed column of the summaries.
summary_diffs AS (
  SELECT
    coalesce(l.id, w.id) AS product_id,
    concat(coalesce(l.set_code, 'unknown'), ':', coalesce(l.set_name, 'Unknown Set')) AS set_key,
    c.col,
    w.id IS NOT NULL AND c.new_value = 'null' AND EXISTS (
      SELECT 1 FROM judged j
      WHERE j.product_id = l.id AND j.blanked AND c.col = 'return_' || j.n || 'd'
    ) AS explained
  FROM live_summaries l
  FULL JOIN new_summaries w ON w.id = l.id
  CROSS JOIN LATERAL (
    SELECT o.key AS col, o.value AS old_value, n.value AS new_value
    FROM jsonb_each(to_jsonb(l)) o
    FULL JOIN jsonb_each(to_jsonb(w)) n ON n.key = o.key
  ) c
  WHERE c.old_value IS DISTINCT FROM c.new_value
),
-- One row per set and changed column of the set analytics.
set_diffs AS (
  SELECT
    coalesce(l.key, w.key) AS set_key,
    CASE
      WHEN c.col IN ('avg30', 'avg90', 'avg365', 'median30', 'median90', 'median365',
                     'consistency90', 'consistency365', 'momentum_score')
        THEN EXISTS (SELECT 1 FROM summary_diffs d WHERE d.explained AND d.set_key = l.key)
      WHEN c.col IN ('invest_score', 'rank')
        THEN EXISTS (SELECT 1 FROM summary_diffs d WHERE d.explained)
      ELSE false
    END AS explained
  FROM live_sets l
  FULL JOIN new_sets w ON w.key = l.key
  CROSS JOIN LATERAL (
    SELECT o.key AS col, o.value AS old_value, n.value AS new_value
    FROM jsonb_each(to_jsonb(l)) o
    FULL JOIN jsonb_each(to_jsonb(w)) n ON n.key = o.key
  ) c
  WHERE c.old_value IS DISTINCT FROM c.new_value
    AND NOT coalesce(
      CASE WHEN jsonb_typeof(c.old_value) = 'number' AND jsonb_typeof(c.new_value) = 'number'
        THEN abs(c.old_value::numeric - c.new_value::numeric)
             <= 1e-9 * greatest(1, abs(c.old_value::numeric), abs(c.new_value::numeric))
      END, false)
)
SELECT
  count(DISTINCT product_id) AS metrics_products,
  count(DISTINCT product_id) FILTER (WHERE missing) AS metrics_missing,
  count(DISTINCT product_id) FILTER (WHERE differs AND NOT blanked) AS metrics_unexplained,
  count(*) FILTER (WHERE blanked) AS returns_blanked,
  count(DISTINCT product_id) FILTER (WHERE blanked) AS products_blanked,
  (SELECT count(*) FROM summary_diffs WHERE explained) AS visible_returns_blanked,
  (SELECT count(*) FROM live_summaries) AS summaries_products,
  (SELECT count(*) FROM live_summaries l FULL JOIN new_summaries w ON w.id = l.id
    WHERE l.id IS NULL OR w.id IS NULL) AS summaries_missing,
  (SELECT count(DISTINCT product_id) FROM summary_diffs WHERE NOT explained) AS summaries_unexplained,
  (SELECT count(*) FROM live_sets) AS sets,
  (SELECT count(*) FROM live_sets l FULL JOIN new_sets w ON w.key = l.key
    WHERE l.key IS NULL OR w.key IS NULL) AS sets_missing,
  (SELECT count(DISTINCT set_key) FROM set_diffs WHERE NOT explained) AS sets_unexplained,
  (SELECT count(*) FROM live_volume) AS volume_products,
  (SELECT count(*) FROM live_volume l FULL JOIN new_volume w ON w.product_id = l.product_id
    WHERE l.product_id IS NULL OR w.product_id IS NULL) AS volume_missing,
  (SELECT count(*) FROM live_volume l JOIN new_volume w ON w.product_id = l.product_id
    WHERE to_jsonb(l) IS DISTINCT FROM to_jsonb(w)) AS volume_differing,
  current_date AS compared_on
FROM judged;
