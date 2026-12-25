-- Live functions against migrations 0037, 0054 and 0055, READ ONLY.
--
-- One SELECT: it creates nothing and works on a read-only connection. It runs
-- the functions deployed right now (live_*) and the bodies from the three
-- migrations (new_*, pasted inline; tests/test_market_data_migrations.py fails
-- if they drift apart) on one snapshot, and compares them row by row.
--
-- Run it in the Supabase SQL editor before applying. It prints one row per
-- check. Every row marked "must be 0" has to be 0, before AND after applying;
-- if one is not, stop: the live function is not the one these migrations were
-- written against (0027 and 0028). The rows marked "changes" show what
-- visitors will see change; after applying they are 0 too.
--
-- Floats are compared with a relative tolerance of 1e-9.

WITH live_metrics AS MATERIALIZED (
  SELECT * FROM public.get_market_product_metrics()
),
live_sets AS MATERIALIZED (
  SELECT * FROM public.get_set_analytics()
),
live_volume AS MATERIALIZED (
  SELECT * FROM public.get_market_product_volume_metrics()
),
-- migrations/0054, get_market_product_returns
new_returns AS MATERIALIZED (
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
  FROM anchors
),
-- migrations/0054, get_market_product_metrics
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
  ) s365
),
-- migrations/0055, get_set_analytics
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
  ORDER BY rank ASC NULLS LAST, name ASC
),
-- migrations/0037, get_market_product_volume_metrics
new_volume AS MATERIALIZED (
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
  LEFT JOIN latest_listings ll ON ll.product_id = ap.id
),
m AS (
  SELECT
    l.product_id IS NULL OR n.product_id IS NULL AS missing,
    l.return_1d AS old_1d, n.return_1d AS new_1d,
    l.max_drawdown_365d AS old_dd, n.max_drawdown_365d AS new_dd,
    l.trend_365d AS old_trend, n.trend_365d AS new_trend,
    (l.return_7d IS NULL AND n.return_7d IS NOT NULL) OR abs(l.return_7d - n.return_7d) > 1e-9 * greatest(1, abs(l.return_7d)) OR (l.return_30d IS NULL AND n.return_30d IS NOT NULL) OR abs(l.return_30d - n.return_30d) > 1e-9 * greatest(1, abs(l.return_30d)) OR (l.return_90d IS NULL AND n.return_90d IS NOT NULL) OR abs(l.return_90d - n.return_90d) > 1e-9 * greatest(1, abs(l.return_90d)) OR (l.return_180d IS NULL AND n.return_180d IS NOT NULL) OR abs(l.return_180d - n.return_180d) > 1e-9 * greatest(1, abs(l.return_180d)) OR (l.return_365d IS NULL AND n.return_365d IS NOT NULL) OR abs(l.return_365d - n.return_365d) > 1e-9 * greatest(1, abs(l.return_365d)) AS returns_differ,
    (l.return_7d IS NOT NULL AND n.return_7d IS NULL) OR (l.return_30d IS NOT NULL AND n.return_30d IS NULL) OR (l.return_90d IS NOT NULL AND n.return_90d IS NULL) OR (l.return_180d IS NOT NULL AND n.return_180d IS NULL) OR (l.return_365d IS NOT NULL AND n.return_365d IS NULL) AS returns_withheld,
    -- 0% from a single change is withheld now; nothing else may differ.
    (l.volatility_90d IS NULL AND n.volatility_90d IS NOT NULL) OR (l.volatility_90d <> 0 AND n.volatility_90d IS NULL) OR abs(l.volatility_90d - n.volatility_90d) > 1e-9 * greatest(1, abs(l.volatility_90d)) OR (l.trend_90d IS NULL) <> (n.trend_90d IS NULL) OR abs(l.trend_90d - n.trend_90d) > 1e-9 * greatest(1, abs(l.trend_90d)) AS series_90_differ,
    l.volatility_90d IS NOT NULL AND n.volatility_90d IS NULL AS volatility_withheld,
    (l.return_1d IS NULL) <> (n.return_1d IS NULL) OR abs(l.return_1d - n.return_1d) > 1e-9 * greatest(1, abs(l.return_1d)) AS return_1d_differs,
    (l.max_drawdown_365d IS NULL) <> (n.max_drawdown_365d IS NULL) OR abs(l.max_drawdown_365d - n.max_drawdown_365d) > 1e-9 * greatest(1, abs(l.max_drawdown_365d)) AS dd_differs,
    (l.trend_365d IS NULL) <> (n.trend_365d IS NULL) OR abs(l.trend_365d - n.trend_365d) > 1e-9 * greatest(1, abs(l.trend_365d)) AS trend_differs
  FROM live_metrics l FULL JOIN new_metrics n USING (product_id)
),
v AS (
  SELECT
    l.product_id IS NULL OR n.product_id IS NULL AS missing,
    l.active_listings IS DISTINCT FROM n.active_listings OR l.total_quantity_available IS DISTINCT FROM n.total_quantity_available OR l.lowest_listing_price IS DISTINCT FROM n.lowest_listing_price OR l.listings_snapshot_date IS DISTINCT FROM n.listings_snapshot_date AS listings_differ,
    n.units_sold_7d > n.units_sold_30d AS week_above_month,
    l.units_sold_30d IS DISTINCT FROM n.units_sold_30d AS units_differ,
    l.units_sold_30d IS NOT NULL AND n.units_sold_30d IS NULL AS units_withheld,
    l.units_sold_30d > 0 AND l.units_sold_prior_30d > 0 AND n.units_sold_prior_30d IS NULL AS trend_withheld,
    l.units_sold_30d, n.units_sold_30d AS new_units_30d
  FROM live_volume l FULL JOIN new_volume n USING (product_id)
),
s AS (
  SELECT
    l.key IS NULL OR n.key IS NULL AS missing,
    l.name IS DISTINCT FROM n.name OR l.code IS DISTINCT FROM n.code OR l.generation IS DISTINCT FROM n.generation OR l.release_date IS DISTINCT FROM n.release_date OR l.days_since_release IS DISTINCT FROM n.days_since_release OR l.product_count IS DISTINCT FROM n.product_count
      OR (l.avg30 IS NULL) <> (n.avg30 IS NULL) OR abs(l.avg30 - n.avg30) > 1e-9 * greatest(1, abs(l.avg30)) OR (l.avg90 IS NULL) <> (n.avg90 IS NULL) OR abs(l.avg90 - n.avg90) > 1e-9 * greatest(1, abs(l.avg90)) OR (l.avg365 IS NULL) <> (n.avg365 IS NULL) OR abs(l.avg365 - n.avg365) > 1e-9 * greatest(1, abs(l.avg365)) OR (l.median30 IS NULL) <> (n.median30 IS NULL) OR abs(l.median30 - n.median30) > 1e-9 * greatest(1, abs(l.median30)) OR (l.median90 IS NULL) <> (n.median90 IS NULL) OR abs(l.median90 - n.median90) > 1e-9 * greatest(1, abs(l.median90)) OR (l.median365 IS NULL) <> (n.median365 IS NULL) OR abs(l.median365 - n.median365) > 1e-9 * greatest(1, abs(l.median365)) OR (l.consistency90 IS NULL) <> (n.consistency90 IS NULL) OR abs(l.consistency90 - n.consistency90) > 1e-9 * greatest(1, abs(l.consistency90)) OR (l.consistency365 IS NULL) <> (n.consistency365 IS NULL) OR abs(l.consistency365 - n.consistency365) > 1e-9 * greatest(1, abs(l.consistency365)) OR (l.trend90 IS NULL) <> (n.trend90 IS NULL) OR abs(l.trend90 - n.trend90) > 1e-9 * greatest(1, abs(l.trend90)) OR (l.price_per_day IS NULL) <> (n.price_per_day IS NULL) OR abs(l.price_per_day - n.price_per_day) > 1e-9 * greatest(1, abs(l.price_per_day)) AS kept_columns_differ,
    (l.volatility90 IS NULL) <> (n.volatility90 IS NULL) OR abs(l.volatility90 - n.volatility90) > 1e-9 * greatest(1, abs(l.volatility90)) AS volatility_differs,
    n.avg30 IS NOT NULL AND n.avg90 IS NOT NULL AND n.avg365 IS NOT NULL AS has_all_returns,
    (l.momentum_score IS NULL) <> (n.momentum_score IS NULL) OR abs(l.momentum_score - n.momentum_score) > 1e-9 * greatest(1, abs(l.momentum_score)) AS momentum_differs,
    (l.rank IS NULL) <> (n.rank IS NULL) AS ranked_differs,
    abs(l.rank - n.rank) AS rank_move
  FROM live_sets l FULL JOIN new_sets n USING (key)
)
SELECT * FROM (
  SELECT 'products missing on one side' AS check_name, count(*) FILTER (WHERE missing)::numeric AS value, 'must be 0' AS expect FROM m
  UNION ALL SELECT '7D to 1Y returns still shown but different', count(*) FILTER (WHERE returns_differ), 'must be 0' FROM m
  UNION ALL SELECT '90-day volatility or trend that differs', count(*) FILTER (WHERE series_90_differ), 'must be 0' FROM m
  UNION ALL SELECT '1D returns still shown but different', count(*) FILTER (WHERE new_1d IS NOT NULL AND return_1d_differs), 'must be 0' FROM m
  UNION ALL SELECT 'volume rows missing on one side', count(*) FILTER (WHERE missing), 'must be 0' FROM v
  UNION ALL SELECT 'listings columns that differ', count(*) FILTER (WHERE listings_differ), 'must be 0' FROM v
  UNION ALL SELECT 'products with more units in 7 days than in 30', count(*) FILTER (WHERE week_above_month), 'must be 0' FROM v
  UNION ALL SELECT 'sets missing on one side', count(*) FILTER (WHERE missing), 'must be 0' FROM s
  UNION ALL SELECT 'set columns other than volatility, drawdown, 1Y trend and scores that differ', count(*) FILTER (WHERE kept_columns_differ), 'must be 0' FROM s
  UNION ALL SELECT 'momentum that differs for a set with all three returns', count(*) FILTER (WHERE has_all_returns AND momentum_differs), 'must be 0' FROM s
  UNION ALL SELECT 'sets that gain or lose a rank', count(*) FILTER (WHERE ranked_differs), 'must be 0' FROM s
  UNION ALL SELECT '1D returns withheld until today has a price', count(*) FILTER (WHERE old_1d IS NOT NULL AND new_1d IS NULL), 'changes' FROM m
  UNION ALL SELECT '  of those, shown as 0.00% now', count(*) FILTER (WHERE old_1d = 0 AND new_1d IS NULL), 'changes' FROM m
  UNION ALL SELECT 'products with a 7D to 1Y return withheld (the price was compared with itself)', count(*) FILTER (WHERE returns_withheld), 'changes' FROM m
  UNION ALL SELECT 'volatilities withheld until there are three prices', count(*) FILTER (WHERE volatility_withheld), 'changes' FROM m
  UNION ALL SELECT 'sets whose volatility changes with them', count(*) FILTER (WHERE volatility_differs), 'changes' FROM s
  UNION ALL SELECT '1Y drawdowns that change', count(*) FILTER (WHERE dd_differs), 'changes' FROM m
  UNION ALL SELECT '  largest change, in points', coalesce(round(max(abs(old_dd - new_dd))::numeric, 2), 0), 'changes' FROM m
  UNION ALL SELECT '1Y trends that change', count(*) FILTER (WHERE trend_differs), 'changes' FROM m
  UNION ALL SELECT '  largest change, in % per day', coalesce(round(max(abs(old_trend - new_trend))::numeric, 4), 0), 'changes' FROM m
  UNION ALL SELECT 'products whose units sold in 30 days change', count(*) FILTER (WHERE units_differ), 'changes' FROM v
  UNION ALL SELECT '  of those, blank from now on', count(*) FILTER (WHERE units_withheld), 'changes' FROM v
  UNION ALL SELECT '  all units sold in 30 days, new minus old', coalesce(sum(new_units_30d - units_sold_30d), 0), 'changes' FROM v
  UNION ALL SELECT 'volume trends withheld until both windows are complete', count(*) FILTER (WHERE trend_withheld), 'changes' FROM v
  UNION ALL SELECT 'sets whose momentum changes (a return is missing)', count(*) FILTER (WHERE momentum_differs), 'changes' FROM s
  UNION ALL SELECT 'sets whose rank changes', count(*) FILTER (WHERE rank_move > 0), 'changes' FROM s
  UNION ALL SELECT '  largest move, in places', coalesce(max(rank_move), 0), 'changes' FROM s
) checks;
