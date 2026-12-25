-- Migration: export_my_data() includes box_recipes.currency (WP38).
--
-- WP06 (migration 0026) added box_recipes.currency ('USD' or 'CAD': the
-- currency the recipe's retail_price and promo_value were typed in). The data
-- export lists its columns one by one (0011, made VOLATILE by 0024) and never
-- learned the new column, so an exported recipe has prices without a unit.
-- WP06 recorded this as an open item in audits/HARDENING_FOLLOWUPS.md.
--
-- The function is patched in place from its live definition
-- (pg_get_functiondef) with one replace() anchored on the line every full
-- definition since 0011 contains: 'promo_value', promo_value,. A patch
-- rather than a full redefinition: later migrations (WP34's 0044, WP35's
-- 0045, WP36's 0046) add their own keys to the same function, and in
-- production a full body copied from 0024 would drop any of them already
-- applied. The patch keeps every other key, raises if the anchor is missing,
-- and does nothing when the key is already there. CREATE OR REPLACE through
-- EXECUTE keeps the owner, the ACL (EXECUTE for authenticated and
-- service_role only, 0024) and VOLATILE (pg_get_functiondef omits it because
-- it is the default).
--
-- WP34's 0044 and WP35's 0045 replace export_my_data with a full body after
-- this file; both bodies carry 'currency', currency. A full redefinition
-- without it would drop the key again: re-run this file afterwards. It is
-- idempotent.
--
-- 0053 (after this file) replaces the function with a full body that has the key.
--
-- This file deliberately never spells out the function's CREATE header, so
-- the "which files define export_my_data" checks of WP34 and WP35 do not see
-- it as a definition.
--
-- Verification (after apply):
--   SELECT position('''currency'', currency' IN
--          pg_get_functiondef('public.export_my_data()'::regprocedure)) > 0;   -- true
--   SELECT p.provolatile, p.prosecdef FROM pg_proc p
--    WHERE p.oid = 'public.export_my_data()'::regprocedure;                    -- v | t
--   SELECT has_function_privilege('anon', 'public.export_my_data()', 'EXECUTE');  -- false

DO $patch$
DECLARE
  v_def text := pg_get_functiondef('public.export_my_data()'::regprocedure);
  v_new text;
BEGIN
  IF position($k$'currency', currency$k$ IN v_def) > 0 THEN
    RETURN; -- already patched: a re-run, or a later migration kept the key
  END IF;

  v_new := replace(v_def,
    $k$'promo_value', promo_value,$k$,
    $k$'promo_value', promo_value, 'currency', currency,$k$);

  -- The anchor must have matched exactly once.
  IF (length(v_new) - length(replace(v_new, $k$'currency', currency$k$, '')))
       / length($k$'currency', currency$k$) <> 1 THEN
    RAISE EXCEPTION 'export_my_data() does not contain the box_recipes object this patch expects; add ''currency'' by hand (WP38)';
  END IF;

  EXECUTE v_new;
END
$patch$;
