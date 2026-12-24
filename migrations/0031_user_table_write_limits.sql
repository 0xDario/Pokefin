-- Migration: limit what a signed-in user can write to their own rows
-- (review 2026-09-25, finding F133).
--
-- RLS decides WHICH rows a user may touch. It cannot decide which COLUMNS or
-- HOW MANY. A signed-in user can call PostgREST directly with their own session
-- token, past the site's routes and their rate limit, so these limits live in
-- the database. Without them one account could fill the disk, and Supabase then
-- makes the whole project read-only.
--
-- 1. profiles: authenticated may read their row and UPDATE username, nothing
--    else. Rows are created by handle_new_user() (0004) and removed by
--    delete_my_account() (0048), both SECURITY DEFINER. email, created_at and
--    updated_at were writable, although export_my_data() reports them as fact.
--    A column REVOKE does nothing while the role holds the table privilege, so
--    this revokes the table privilege and grants one column back.
-- 2. portfolio_lots: read only. The app has never written it, and a table with
--    no writer needs no limit. A feature that writes lots grants INSERT again
--    and adds a cap.
-- 3. TRUNCATE (which ignores RLS), REFERENCES and TRIGGER came with Supabase's
--    default GRANT ALL. PostgREST cannot use them, and nothing here needs them.
-- 4. Sizes that were missing: box_recipes.packs (one 2 MB element passed the
--    50-element check in 0008) and portfolios.name.
-- 5. Row caps, far above real use (2026-12-24: at most 24 holdings and 1 recipe
--    per user):
--      portfolio_holdings   1000 per portfolio (PostgREST returns at most 1000
--                           rows per request). A user has one portfolio
--                           (portfolios_user_id_uidx, 0003), so per user too.
--      box_recipes          100 per user (GET /api/box-recipes lists 100)
--    They raise program_limit_exceeded (54000), which app/lib/rowLimits.ts
--    turns into a message. They are checked after the insert, once for each
--    statement: a repeated attempt whose first answer got lost then still fails
--    on its idempotency key (23505, "already saved"), also in the last free
--    place. An advisory lock per owner makes them exact when many requests
--    arrive at once. Rows above a cap stay; only new ones are refused. The caps
--    apply to service_role and SECURITY DEFINER functions too.
--
-- Pre-check (every count must be 0):
--   SELECT
--     (SELECT count(*) FROM public.box_recipes
--       WHERE octet_length(packs::text) > 8192)        AS big_packs,
--     (SELECT count(*) FROM public.portfolios
--       WHERE char_length(name) NOT BETWEEN 1 AND 200) AS bad_portfolio_names;
--
-- Verification (expect: t f f f f f, 2, 2):
--   SELECT has_column_privilege('authenticated', 'public.profiles', 'username', 'UPDATE'),
--          has_column_privilege('authenticated', 'public.profiles', 'email', 'UPDATE'),
--          has_table_privilege('authenticated', 'public.profiles', 'INSERT'),
--          has_table_privilege('authenticated', 'public.profiles', 'DELETE'),
--          has_table_privilege('authenticated', 'public.portfolio_lots', 'INSERT'),
--          has_table_privilege('authenticated', 'public.portfolio_holdings', 'TRUNCATE'),
--          (SELECT count(*) FROM pg_trigger WHERE tgname LIKE '%\_row\_cap\_trg'),
--          (SELECT count(*) FROM pg_constraint
--            WHERE conname IN ('box_recipes_packs_size', 'portfolios_name_len') AND convalidated);
--
-- Safe before or after the matching frontend deploy: nobody is near a cap.
-- Idempotent.

-- ============================================================
-- 1 to 3. Privileges
-- ============================================================

REVOKE INSERT, UPDATE, DELETE ON public.profiles FROM authenticated;
GRANT UPDATE (username) ON public.profiles TO authenticated;

REVOKE INSERT, UPDATE, DELETE ON public.portfolio_lots FROM authenticated;

REVOKE TRUNCATE, REFERENCES, TRIGGER
  ON public.profiles, public.portfolios, public.portfolio_holdings,
     public.portfolio_lots, public.box_recipes, public.auth_events
  FROM anon, authenticated;

-- ============================================================
-- 4. Sizes
-- ============================================================

DO $$ BEGIN
  ALTER TABLE public.box_recipes
    ADD CONSTRAINT box_recipes_packs_size
    CHECK (octet_length(packs::text) <= 8192);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE public.portfolios
    ADD CONSTRAINT portfolios_name_len
    CHECK (char_length(name) BETWEEN 1 AND 200);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ============================================================
-- 5. Row caps
-- ============================================================

CREATE OR REPLACE FUNCTION public.enforce_owner_row_cap()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  owner_column text := TG_ARGV[0];
  row_cap      integer := TG_ARGV[1]::integer;
  added        record;
  row_count    integer;
BEGIN
  FOR added IN EXECUTE format(
    'SELECT DISTINCT %1$I AS owner FROM new_rows WHERE %1$I IS NOT NULL', owner_column
  ) LOOP
    -- One writer at a time for each owner: the count then sees everything the
    -- others committed, next to the rows of this statement.
    PERFORM pg_advisory_xact_lock(hashtextextended(TG_TABLE_NAME || ':' || added.owner::text, 0));
    -- LIMIT stops counting just above the cap.
    EXECUTE format(
      'SELECT count(*) FROM (SELECT 1 FROM %I.%I WHERE %I = $1 LIMIT %s) capped',
      TG_TABLE_SCHEMA, TG_TABLE_NAME, owner_column, row_cap + 1
    ) INTO row_count USING added.owner;
    IF row_count > row_cap THEN
      RAISE EXCEPTION '% row limit reached', TG_TABLE_NAME
        USING ERRCODE = 'program_limit_exceeded',
              HINT = format('At most %s rows per %s.', row_cap, owner_column);
    END IF;
  END LOOP;
  RETURN NULL;
END
$$;

-- For triggers only, not callable over PostgREST (same rule as 0006 and 0012).
REVOKE ALL ON FUNCTION public.enforce_owner_row_cap() FROM public, anon, authenticated;

DROP TRIGGER IF EXISTS portfolio_holdings_row_cap_trg ON public.portfolio_holdings;
CREATE TRIGGER portfolio_holdings_row_cap_trg
  AFTER INSERT ON public.portfolio_holdings
  REFERENCING NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION public.enforce_owner_row_cap('portfolio_id', '1000');

DROP TRIGGER IF EXISTS box_recipes_row_cap_trg ON public.box_recipes;
CREATE TRIGGER box_recipes_row_cap_trg
  AFTER INSERT ON public.box_recipes
  REFERENCING NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION public.enforce_owner_row_cap('user_id', '100');
