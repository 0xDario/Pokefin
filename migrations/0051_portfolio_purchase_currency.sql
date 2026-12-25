-- Migration: keep the currency and the price a holding was bought in
-- (bug portfolio-2; column names and trigger follow WP36 of audits/remediation).
--
-- A Canadian who paid C$129.99 could only store a US dollar price. The site
-- then showed the cost in CAD at today's rate, so it changed every day and
-- never matched the receipt.
--
-- 1. portfolio_holdings gains
--      purchase_currency      'USD' or 'CAD', default 'USD'
--      purchase_price_native  what one unit cost in CAD, exactly as entered
--                             (numeric, so 129.99 stays 129.99). NULL for USD.
--    purchase_price_usd stays NOT NULL and every existing reader keeps working.
--    For a CAD row the trigger below computes it with the exchange rate of the
--    purchase date, whatever way the row is written:
--      * the newest exchange_rates row of that day or before it;
--      * before the first known rate (2025-07-04), that first rate. The site
--        says so where it shows a converted cost.
--    An UPDATE that changes neither the CAD price, the currency nor the date
--    keeps the stored US dollar price.
--    With no rate at all the write fails with SQLSTATE PF001 (portfolioInput.ts
--    words it).
--    Existing rows are not changed: they are USD.
-- 2. get_daily_exchange_rates(): the last rate of each day as
--    [["2025-07-04", 1.3612], ...], oldest first. One jsonb value, because
--    PostgREST cuts a list off at 1000 rows and exchange_rates holds about 26
--    rows a day. Uses the same rule as the trigger ("last row of the day"), so
--    the site and the stored US dollar price agree. anon may call it:
--    exchange_rates is public.
--
-- Row level security and table grants are unchanged: the holdings_self policy
-- (0014) and the grants on the table cover the new columns.
--
-- For later migrations: export_my_data() does not return the two columns yet.
-- The next one that redefines it must add them.
--
-- Safe before or after the matching frontend deploy: older code never names the
-- columns, and the new code saves US dollar prices without them.
-- Idempotent.
--
-- Verification (expect: 2, 0, t, t, f):
--   SELECT
--     (SELECT count(*) FROM information_schema.columns
--       WHERE table_schema = 'public' AND table_name = 'portfolio_holdings'
--         AND column_name IN ('purchase_currency', 'purchase_price_native')),
--     (SELECT count(*) FROM public.portfolio_holdings WHERE purchase_currency <> 'USD'),
--     EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'portfolio_holdings_purchase_currency_trg'),
--     jsonb_array_length(public.get_daily_exchange_rates())
--       = (SELECT count(DISTINCT recorded_at::date) FROM public.exchange_rates),
--     has_function_privilege('authenticated', 'public.apply_purchase_currency()', 'EXECUTE');
--   (The second number grows once people save prices in CAD.)

ALTER TABLE public.portfolio_holdings
  ADD COLUMN IF NOT EXISTS purchase_currency text NOT NULL DEFAULT 'USD',
  ADD COLUMN IF NOT EXISTS purchase_price_native numeric;

DO $$ BEGIN
  ALTER TABLE public.portfolio_holdings
    ADD CONSTRAINT portfolio_holdings_purchase_currency_valid
    CHECK (purchase_currency IN ('USD', 'CAD'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE public.portfolio_holdings
    ADD CONSTRAINT portfolio_holdings_native_price_sane
    CHECK (purchase_price_native IS NULL OR purchase_price_native BETWEEN 0 AND 1000000);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE public.portfolio_holdings
    ADD CONSTRAINT portfolio_holdings_cad_has_native
    CHECK (purchase_currency = 'USD' OR purchase_price_native IS NOT NULL);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE OR REPLACE FUNCTION public.apply_purchase_currency()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_rate double precision;
BEGIN
  IF NEW.purchase_currency = 'USD' THEN
    NEW.purchase_price_native := NULL;
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE'
     AND OLD.purchase_currency = NEW.purchase_currency
     AND OLD.purchase_price_native = NEW.purchase_price_native
     AND OLD.purchase_date = NEW.purchase_date THEN
    NEW.purchase_price_usd := OLD.purchase_price_usd;
    RETURN NEW;
  END IF;

  SELECT r.usd_to_cad INTO v_rate
    FROM public.exchange_rates r
   WHERE r.recorded_at < NEW.purchase_date + 1
   ORDER BY r.recorded_at DESC, r.id DESC
   LIMIT 1;

  -- Bought before the first rate we have: the last rate of that first day.
  IF v_rate IS NULL THEN
    SELECT r.usd_to_cad INTO v_rate
      FROM public.exchange_rates r
     WHERE r.recorded_at < (SELECT min(f.recorded_at)::date + 1 FROM public.exchange_rates f)
     ORDER BY r.recorded_at DESC, r.id DESC
     LIMIT 1;
  END IF;

  IF v_rate IS NULL THEN
    RAISE EXCEPTION 'no exchange rate for %', NEW.purchase_date USING ERRCODE = 'PF001';
  END IF;

  -- A missing CAD price stays missing: the CHECK above refuses the row.
  NEW.purchase_price_usd :=
    round(coalesce(NEW.purchase_price_native, 0) / v_rate::numeric, 6)::double precision;
  RETURN NEW;
END
$$;

-- For the trigger only, not callable over PostgREST (same rule as 0031).
REVOKE ALL ON FUNCTION public.apply_purchase_currency() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS portfolio_holdings_purchase_currency_trg ON public.portfolio_holdings;
CREATE TRIGGER portfolio_holdings_purchase_currency_trg
  BEFORE INSERT OR UPDATE ON public.portfolio_holdings
  FOR EACH ROW EXECUTE FUNCTION public.apply_purchase_currency();

CREATE OR REPLACE FUNCTION public.get_daily_exchange_rates()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_array(d.day, d.usd_to_cad) ORDER BY d.day), '[]'::jsonb)
  FROM (
    SELECT DISTINCT ON (r.recorded_at::date) r.recorded_at::date AS day, r.usd_to_cad
    FROM public.exchange_rates r
    WHERE r.recorded_at IS NOT NULL
    ORDER BY r.recorded_at::date, r.recorded_at DESC, r.id DESC
  ) d
$$;

REVOKE EXECUTE ON FUNCTION public.get_daily_exchange_rates() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_daily_exchange_rates() TO anon, authenticated, service_role;
