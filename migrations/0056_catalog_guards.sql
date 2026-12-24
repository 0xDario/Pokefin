-- Migration: one name per product, and close an unused public function.
--
-- 1. Two active products in the same set, of the same type, with the same
--    variant look identical everywhere on the site. On 2026-12-24 that was
--    true for 344 and 369 (Destined Rivals Premium Collection) and for 358
--    and 360 (Lost Origin Ultra-Premium Collection); their variants were
--    filled in from their TCGplayer pages the same day. The unique index
--    keeps it from happening again: a product that needs telling apart must
--    be given a variant when it is added.
--
-- 2. get_price_history_deduplicated(bigint[], text) is SECURITY DEFINER, has
--    no limit on what it reads, and nothing calls it. 0012 revoked EXECUTE
--    from anon only, which changes nothing while PUBLIC still holds it. This
--    revokes all of them. service_role keeps it.
--
-- Idempotent.
--
-- Pre-check (expect no rows, or the index cannot be created):
--   SELECT set_id, product_type_id, coalesce(variant, ''), array_agg(id)
--     FROM public.products WHERE active GROUP BY 1, 2, 3 HAVING count(*) > 1;
--
-- Verification (expect true, false, false):
--   SELECT to_regclass('public.products_one_name_per_product_uidx') IS NOT NULL,
--          has_function_privilege('anon', 'public.get_price_history_deduplicated(bigint[], text)', 'EXECUTE'),
--          has_function_privilege('authenticated', 'public.get_price_history_deduplicated(bigint[], text)', 'EXECUTE');

CREATE UNIQUE INDEX IF NOT EXISTS products_one_name_per_product_uidx
  ON public.products (set_id, product_type_id, (coalesce(variant, '')))
  WHERE active;

REVOKE EXECUTE ON FUNCTION public.get_price_history_deduplicated(bigint[], text)
  FROM PUBLIC, anon, authenticated;
