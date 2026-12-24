-- WP10 live-versus-new check for migrations 0027 and 0028, READ ONLY.
--
-- One SELECT: it creates nothing and works on a read-only connection. It runs
-- the functions deployed right now (live_*) and the bodies from
-- migrations/0027 and 0028 (new_*, pasted inline) on one snapshot and compares
-- them row by row. Unlike WP10-market-metrics-equivalence.sql, "old" here is
-- the function that is really live, not the text of the old migration file.
--
-- psql: wrap it so nothing can be written, whatever the script contains:
--   BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
--   \i audits/remediation/sql/WP10-live-vs-new-readonly.sql
--   ROLLBACK;
-- Supabase SQL editor or MCP: run the file on its own. They show only the last
-- statement's result, so a trailing ROLLBACK would hide the row.
--
-- Expect one row. Before applying 0027 and 0028:
--   metrics_missing, metrics_unexplained, volume_missing, volume_differing = 0
--   returns_blanked, products_blanked = what the anchor-age rule removes
--   visible_returns_blanked = the part of it the site shows today (the 0023
--     freshness gate already hides the rest)
-- After applying them every column except the two product counts is 0.
-- metrics_unexplained counts products with any difference other than
-- "return_7d .. return_365d became NULL and no price was recorded between
-- (target date - tolerance) and the target date". If it is not 0, the live
-- function is not the one in 20260506: stop and look at pg_get_functiondef.
--
-- Floats are compared with a relative tolerance of 1e-9.

WITH live_metrics AS MATERIALIZED (
  SELECT * FROM public.get_market_product_metrics()
),
live_volume AS MATERIALIZED (
  SELECT * FROM public.get_market_product_volume_metrics()
),
live_summaries AS MATERIALIZED (
  SELECT * FROM public.get_market_product_summaries()
),
new_metrics AS MATERIALIZED (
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
  LEFT JOIN trend_365 ON trend_365.product_id = anchors.product_id
),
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
    c.n, c.tolerance, c.old_value, c.new_value,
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
      ) AS blanked,
    CASE mc.n
      WHEN 7 THEN s.return_7d
      WHEN 30 THEN s.return_30d
      WHEN 90 THEN s.return_90d
      WHEN 180 THEN s.return_180d
      WHEN 365 THEN s.return_365d
    END IS NOT NULL AS shown_today
  FROM metric_cells mc
  LEFT JOIN live_summaries s ON s.id = mc.product_id
)
SELECT
  count(DISTINCT product_id) AS metrics_products,
  count(DISTINCT product_id) FILTER (WHERE missing) AS metrics_missing,
  count(DISTINCT product_id) FILTER (WHERE differs AND NOT blanked) AS metrics_unexplained,
  count(*) FILTER (WHERE blanked) AS returns_blanked,
  count(DISTINCT product_id) FILTER (WHERE blanked) AS products_blanked,
  count(*) FILTER (WHERE blanked AND shown_today) AS visible_returns_blanked,
  (SELECT count(*) FROM live_volume) AS volume_products,
  (SELECT count(*) FROM live_volume l FULL JOIN new_volume w ON w.product_id = l.product_id
    WHERE l.product_id IS NULL OR w.product_id IS NULL) AS volume_missing,
  (SELECT count(*) FROM live_volume l JOIN new_volume w ON w.product_id = l.product_id
    WHERE to_jsonb(l) IS DISTINCT FROM to_jsonb(w)) AS volume_differing,
  current_date AS compared_on
FROM judged;
