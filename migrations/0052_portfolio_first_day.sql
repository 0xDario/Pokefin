-- Migration: the first day the portfolio chart can show (bug portfolio-7).
--
-- The "ALL" range of the chart asked for 365 days, the same as "1Y", so older
-- history was missing without a word. get_portfolio_first_day returns the first
-- day on which the portfolio held a product that already had a recorded price;
-- the route then asks get_portfolio_history (0029) for the days since. NULL when
-- the portfolio is empty, has no priced product, or is not the caller's.
--
-- SECURITY INVOKER on purpose: the holdings_self RLS policy (0014) limits
-- portfolio_holdings to the caller's own rows. One index probe per product
-- (product_id, recorded_at).
--
-- Safe before or after the matching frontend deploy: until it is applied, ALL
-- shows one year, as before.
-- Idempotent.
--
-- Verification:
--   python verify_migration.py migrations/0052_portfolio_first_day.sql
--   (run the printed SQL; expect every row OK)

CREATE OR REPLACE FUNCTION public.get_portfolio_first_day(p_portfolio_id bigint)
RETURNS date
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  SELECT min(greatest(held.bought, first_price.day))
  FROM (
    SELECT h.product_id, min(h.purchase_date) AS bought
    FROM public.portfolio_holdings h
    WHERE h.portfolio_id = p_portfolio_id
    GROUP BY h.product_id
  ) held
  CROSS JOIN LATERAL (
    SELECT p.recorded_at::date AS day
    FROM public.product_price_history p
    WHERE p.product_id = held.product_id
    ORDER BY p.recorded_at
    LIMIT 1
  ) first_price
$$;

REVOKE EXECUTE ON FUNCTION public.get_portfolio_first_day(bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_portfolio_first_day(bigint) TO authenticated, service_role;
