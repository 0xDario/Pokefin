-- Migration: plausibility guard for scraped prices (review 2026-09-25, F083).
--
-- 1. Upper bound on usd_price for products and product_price_history, plus
--    the > 0 lower bound products never had (history already has it). The
--    scraper drops prices at or above PRICE_ABSOLUTE_MAX_USD (500000,
--    main.py) before they reach the database; these CHECKs are the backstop
--    for every other writer. 1000000 must match PRICE_DB_MAX_USD in main.py.
-- 2. public.product_price_pending holds a scraped price that moved 3x or more
--    (up or down) against the stored price. main.py writes such a price only
--    when the next run observes it again within 10 percent. Only the scraper
--    (service_role) uses this table: RLS is on with no policies, and PUBLIC,
--    anon and authenticated hold no privileges.
--
-- Idempotent: the constraints are added in DO blocks that ignore an existing
-- constraint of the same name, and the table uses IF NOT EXISTS.
--
-- Pre-check (run first; must return zero rows, see WP16 Owner actions):
--   SELECT 'products' AS tbl, id, usd_price FROM public.products
--    WHERE usd_price IS NOT NULL AND (usd_price <= 0 OR usd_price >= 1000000)
--   UNION ALL
--   SELECT 'product_price_history', id, usd_price FROM public.product_price_history
--    WHERE usd_price >= 1000000;
--
-- Verification:
--   SELECT conname, convalidated FROM pg_constraint
--    WHERE conname IN ('products_usd_price_sane',
--                      'product_price_history_usd_price_sane');
--   (expect 2 rows, convalidated = true)
--   python3 verify_migration.py migrations/0030_price_plausibility_guard.sql
--   (paste the printed SQL; expect 26 rows, all OK)

DO $$ BEGIN
  ALTER TABLE public.products
    ADD CONSTRAINT products_usd_price_sane
      CHECK (usd_price IS NULL OR (usd_price > 0 AND usd_price < 1000000));
EXCEPTION WHEN duplicate_object OR duplicate_table THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE public.product_price_history
    ADD CONSTRAINT product_price_history_usd_price_sane
      CHECK (usd_price < 1000000);
EXCEPTION WHEN duplicate_object OR duplicate_table THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS public.product_price_pending (
  product_id bigint PRIMARY KEY
    REFERENCES public.products(id) ON DELETE CASCADE,
  usd_price double precision NOT NULL
    CHECK (usd_price > 0 AND usd_price < 1000000),
  observed_at timestamp with time zone NOT NULL DEFAULT now()
);

ALTER TABLE public.product_price_pending ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.product_price_pending FROM PUBLIC;
REVOKE ALL ON public.product_price_pending FROM anon;
REVOKE ALL ON public.product_price_pending FROM authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.product_price_pending TO service_role;
