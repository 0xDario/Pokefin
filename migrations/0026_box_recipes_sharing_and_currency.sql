-- Migration: box recipe sharing is decided by the database, recipes remember
-- their currency, and the public share lookup stops leaking the owner id.
--
-- Review findings (audits/2026-09-25-security-performance-ux-review.md):
--   F131  share codes were chosen by the client with no format check, so any
--         signed-in user could publish under a 1-character code, and
--         get_shared_recipe returned the whole row, including the owner's
--         auth.users UUID, to anonymous callers.
--   F055  the UI never set is_public, so sharing never worked, and legacy
--         pre-0005 rows kept a share_code that no longer resolves. With the
--         trigger below the client can only flip is_public; the code itself
--         is server-owned.
--   F059  recipes stored retail/promo prices with no currency.
--
-- What this does (idempotent; safe to re-run):
--   1. box_recipes.currency ('USD' | 'CAD'). Existing rows are backfilled to
--      'CAD' because the calculator's currency selector has defaulted to CAD
--      since the first commit (useCurrencyConversion.ts initialCurrency), so
--      that is what an existing recipe's prices were typed in. New rows get
--      'USD' if a writer ever omits the column; the app always sends it.
--   2. Normalises existing share data so the constraints can be added:
--      private rows lose any leftover code (pre-0005 rows were auto-shared);
--      public rows without a well-formed code get a fresh one.
--   3. CHECK constraints: 32 lowercase hex chars; a code exists exactly when
--      the recipe is public; currency is USD or CAD.
--   4. BEFORE INSERT OR UPDATE trigger: whatever the client sends for
--      share_code is ignored. is_public = true keeps the current code or mints
--      a new 128-bit one; is_public = false clears it (the old link dies, and
--      sharing again mints a new code).
--   5. get_shared_recipe returns only the fields the calculator renders:
--      no id, no user_id, no share_code, no timestamps. The return type
--      changes, so the function is dropped and recreated; the search_path pin
--      and the EXECUTE grants are re-applied by hand (see 0023's header for
--      why a recreated function must have its grants restated).
--
-- Share codes are md5 over two gen_random_uuid() values: 244 bits from the
-- server CSPRNG, folded to 128 bits of output. md5 is used only as a
-- fixed-width mixer here, not for collision resistance. gen_random_uuid() is
-- core PostgreSQL (13+), so this needs no pgcrypto and no extensions schema.
--
-- verify_migration.py checks the two functions and their grants; the column,
-- constraints, trigger, UPDATEs and DO blocks are listed as NOT VERIFIED
-- (exit code 3). Check those with:
--   SELECT conname, pg_get_constraintdef(oid) FROM pg_constraint
--    WHERE conrelid = 'public.box_recipes'::regclass
--      AND conname IN ('box_recipes_share_code_format',
--                      'box_recipes_share_code_iff_public',
--                      'box_recipes_currency_valid');           -- expect 3 rows
--   SELECT tgname, tgenabled FROM pg_trigger
--    WHERE tgrelid = 'public.box_recipes'::regclass
--      AND tgname = 'box_recipes_share_code_trg';               -- expect 1 row, 'O'
--   SELECT column_default, is_nullable FROM information_schema.columns
--    WHERE table_schema = 'public' AND table_name = 'box_recipes'
--      AND column_name = 'currency';                           -- expect 'USD'::text, NO

-- ============================================================
-- 1. currency column
-- ============================================================

ALTER TABLE public.box_recipes
  ADD COLUMN IF NOT EXISTS currency text NOT NULL DEFAULT 'CAD';

ALTER TABLE public.box_recipes
  ALTER COLUMN currency SET DEFAULT 'USD';

-- ============================================================
-- 2. Normalise existing share data
-- ============================================================

UPDATE public.box_recipes
   SET share_code = NULL
 WHERE NOT is_public
   AND share_code IS NOT NULL;

UPDATE public.box_recipes
   SET share_code = md5(gen_random_uuid()::text || gen_random_uuid()::text)
 WHERE is_public
   AND (share_code IS NULL OR share_code !~ '^[0-9a-f]{32}$');

-- ============================================================
-- 3. Constraints
-- ============================================================

DO $$ BEGIN
  ALTER TABLE public.box_recipes
    ADD CONSTRAINT box_recipes_share_code_format
    CHECK (share_code IS NULL OR share_code ~ '^[0-9a-f]{32}$');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE public.box_recipes
    ADD CONSTRAINT box_recipes_share_code_iff_public
    CHECK (is_public = (share_code IS NOT NULL));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE public.box_recipes
    ADD CONSTRAINT box_recipes_currency_valid
    CHECK (currency IN ('USD', 'CAD'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ============================================================
-- 4. Server-owned share codes
-- ============================================================

CREATE OR REPLACE FUNCTION public.box_recipes_share_code_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.is_public THEN
    IF TG_OP = 'UPDATE'
       AND OLD.share_code IS NOT NULL
       AND OLD.share_code ~ '^[0-9a-f]{32}$' THEN
      NEW.share_code := OLD.share_code;
    ELSE
      NEW.share_code := md5(gen_random_uuid()::text || gen_random_uuid()::text);
    END IF;
  ELSE
    NEW.share_code := NULL;
  END IF;
  RETURN NEW;
END
$$;

-- Trigger-only helper: not callable over PostgREST (same rule as 0006/0012).
REVOKE ALL ON FUNCTION public.box_recipes_share_code_guard() FROM public, anon, authenticated;

DROP TRIGGER IF EXISTS box_recipes_share_code_trg ON public.box_recipes;
CREATE TRIGGER box_recipes_share_code_trg
  BEFORE INSERT OR UPDATE ON public.box_recipes
  FOR EACH ROW
  EXECUTE FUNCTION public.box_recipes_share_code_guard();

-- ============================================================
-- 5. get_shared_recipe without the owner id
-- ============================================================

DROP FUNCTION IF EXISTS public.get_shared_recipe(text);

CREATE FUNCTION public.get_shared_recipe(p_share_code text)
RETURNS TABLE (
  name text,
  retail_price double precision,
  promo_value double precision,
  packs jsonb,
  currency text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT r.name, r.retail_price, r.promo_value, r.packs, r.currency
    FROM public.box_recipes r
   WHERE r.share_code = p_share_code
     AND r.is_public = true
   LIMIT 1;
$$;

REVOKE ALL    ON FUNCTION public.get_shared_recipe(text) FROM public;
GRANT EXECUTE ON FUNCTION public.get_shared_recipe(text) TO anon, authenticated, service_role;
