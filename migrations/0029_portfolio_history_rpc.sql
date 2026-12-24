-- Migration: Portfolio value history computed in the database (review
-- finding F145).
--
-- The portfolio chart used to download every daily price row for every held
-- product to the browser (up to 300 serial 1000-row pages ordered by
-- (recorded_at, id), which the (product_id, recorded_at DESC) index cannot
-- serve) and fold them into one number per day in
-- frontend/app/lib/portfolio.ts. A 1Y chart for 23 holdings moved about 8,200
-- rows in 9 round trips to draw 366 points.
--
-- get_portfolio_history returns those points directly, one row per UTC day
-- from current_date - p_days through current_date (p_days + 1 rows), with the
-- same rules the browser fold applied:
--   * held quantity on day d = sum(quantity) of the portfolio's holdings with
--     purchase_date <= d; a product is "held" when that sum is > 0.
--     portfolio_lots is not read: the app never writes it and the browser fold
--     never used it.
--   * price on day d = the newest product_price_history row recorded on or
--     before UTC date d (recorded_at < d + 1), one backward probe of
--     (product_id, recorded_at DESC).
--   * that price counts only if it was recorded on or after d - 14.
--     14 = PRICE_STALENESS_TOLERANCE_DAYS in frontend/app/lib/marketPulse.ts,
--     the same tolerance 0023 applies to the catalog price. Keep them in sync.
--   * value = sum(quantity * price) over the priced products, NULL when no held
--     product is priced that day (zero would read as a worthless portfolio).
--   * priced_products / held_products = how much of the portfolio the value
--     covers.
-- A portfolio with no holdings, or one the caller cannot see, returns no rows.
--
-- SECURITY INVOKER on purpose: the holdings_self RLS policy (0014) limits
-- portfolio_holdings to the caller's own rows, so passing someone else's
-- portfolio id yields zero rows. Do not make this SECURITY DEFINER.
-- anon has no business calling it (0013 revoked anon's table grants on
-- portfolio_holdings anyway), so EXECUTE is revoked from PUBLIC and anon.
-- p_days is clamped to 0..3650 so a caller cannot ask for an unbounded series.
--
-- Idempotent.
--
-- Verification:
--   python verify_migration.py migrations/0029_portfolio_history_rpc.sql
--   (run the printed SQL; expect every row OK)
--
--   -- As a signed-in user through the app: GET /api/portfolio/history?days=30
--   -- returns 31 points. In the SQL editor (runs as postgres, bypasses RLS):
--   SELECT * FROM public.get_portfolio_history(<portfolio id>, 30);
--   -- expect 31 rows, point_date ascending, ending on current_date.

CREATE OR REPLACE FUNCTION public.get_portfolio_history(
  p_portfolio_id bigint,
  p_days integer
)
RETURNS TABLE (
  point_date date,
  value double precision,
  priced_products integer,
  held_products integer
)
LANGUAGE sql
STABLE
SECURITY INVOKER
AS $$
WITH held AS (
  -- RLS (holdings_self) filters this to the caller's own rows.
  SELECT h.product_id, h.purchase_date, h.quantity
  FROM public.portfolio_holdings h
  WHERE h.portfolio_id = p_portfolio_id
),
days AS (
  SELECT current_date - s.i AS day
  FROM generate_series(0, LEAST(GREATEST(coalesce(p_days, 0), 0), 3650)) AS s(i)
  WHERE EXISTS (SELECT 1 FROM held)
),
positions AS (
  -- Cumulative quantity per product per day, by purchase_date.
  SELECT d.day, held.product_id, sum(held.quantity) AS quantity
  FROM days d
  JOIN held ON held.purchase_date <= d.day
  GROUP BY d.day, held.product_id
),
valued AS (
  SELECT
    pos.day,
    pos.quantity,
    CASE WHEN lp.recorded_at >= pos.day - 14 THEN lp.usd_price END AS usd_price
  FROM positions pos
  LEFT JOIN LATERAL (
    SELECT h.usd_price, h.recorded_at
    FROM public.product_price_history h
    WHERE h.product_id = pos.product_id
      AND h.recorded_at < pos.day + 1
    ORDER BY h.recorded_at DESC
    LIMIT 1
  ) lp ON true
  WHERE pos.quantity > 0
)
SELECT
  d.day AS point_date,
  sum(v.quantity * v.usd_price) AS value,
  count(v.usd_price)::integer AS priced_products,
  count(v.quantity)::integer AS held_products
FROM days d
LEFT JOIN valued v ON v.day = d.day
GROUP BY d.day
ORDER BY d.day;
$$;

ALTER FUNCTION public.get_portfolio_history(bigint, integer)
  SET search_path = public;

REVOKE EXECUTE ON FUNCTION public.get_portfolio_history(bigint, integer)
  FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.get_portfolio_history(bigint, integer)
  TO authenticated, service_role;
