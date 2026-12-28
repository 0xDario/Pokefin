-- Puts back what a dump of the database leaves out. Run it as the last file when
-- a dump is loaded into a new Supabase project (restore/README.md, step 3). It
-- can be run again at any time: a second run changes nothing.
--
-- A migration that adds a trigger to auth.users, or takes a right away from anon
-- or authenticated, needs its line here too. frontend/e2e/restore.test.mjs
-- rebuilds a database from a dump and fails when one is missing.

BEGIN;

-- 1. Rights. A dump lists the rights that exist, not those that were taken away.
--    A new project may give visitors (anon) and members (authenticated) every
--    right on every new table and function, so take these away again. The lines
--    only ever take away, but for the last one. An object that an older dump
--    does not have is left out.
DO $$
DECLARE
  line record;
BEGIN
  FOR line IN
    SELECT * FROM (VALUES
      -- Members' tables: nothing for visitors (0013), and for members no more
      -- than the row level security rules expect (0001, 0008, 0013, 0031). These
      -- are the rights that the migrations name. ALL would also take MAINTAIN away,
      -- which Postgres 17 added and the old database still has; no request can use it.
      ('TABLE', 'public.box_recipes', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER', 'anon'),
      ('TABLE', 'public.box_recipes', 'TRUNCATE, REFERENCES, TRIGGER', 'authenticated'),
      ('TABLE', 'public.portfolios', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER', 'anon'),
      ('TABLE', 'public.portfolios', 'TRUNCATE, REFERENCES, TRIGGER', 'authenticated'),
      ('TABLE', 'public.portfolio_holdings', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER', 'anon'),
      ('TABLE', 'public.portfolio_holdings', 'TRUNCATE, REFERENCES, TRIGGER', 'authenticated'),
      ('TABLE', 'public.portfolio_lots', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER', 'anon'),
      ('TABLE', 'public.portfolio_lots', 'INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER', 'authenticated'),
      ('TABLE', 'public.profiles', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER', 'anon'),
      ('TABLE', 'public.profiles', 'INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER', 'authenticated'),
      -- Only the server's own functions (0010) and the scraper (0030) use these.
      ('TABLE', 'public.auth_events', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER', 'anon, authenticated'),
      ('TABLE', 'public.product_price_pending', 'ALL', 'anon, authenticated'),
      -- An old copy without row level security, so this is its only lock (0012).
      ('TABLE', 'public.product_price_history_backup_20260128', 'SELECT, INSERT, UPDATE, DELETE',
       'anon, authenticated'),
      -- Functions that only triggers call (0006, 0010, 0026, 0031, 0051, 0057).
      ('FUNCTION', 'public.apply_purchase_currency()', 'EXECUTE', 'PUBLIC, anon, authenticated'),
      ('FUNCTION', 'public.box_recipes_share_code_guard()', 'EXECUTE', 'PUBLIC, anon, authenticated'),
      ('FUNCTION', 'public.enforce_owner_row_cap()', 'EXECUTE', 'PUBLIC, anon, authenticated'),
      ('FUNCTION', 'public.handle_new_profile_portfolio()', 'EXECUTE', 'PUBLIC, anon, authenticated'),
      ('FUNCTION', 'public.handle_new_user()', 'EXECUTE', 'PUBLIC, anon, authenticated'),
      ('FUNCTION', 'public.log_auth_event_users()', 'EXECUTE', 'PUBLIC, anon, authenticated'),
      ('FUNCTION', 'public.take_unconfirmed_username()', 'EXECUTE', 'PUBLIC, anon, authenticated'),
      -- Unused, and it reads past row level security (0056).
      ('FUNCTION', 'public.get_price_history_deduplicated(bigint[], text)', 'EXECUTE', 'PUBLIC, anon, authenticated'),
      -- For members only (0006, 0024, 0029, 0052).
      ('FUNCTION', 'public.delete_my_account()', 'EXECUTE', 'PUBLIC, anon'),
      ('FUNCTION', 'public.export_my_data()', 'EXECUTE', 'PUBLIC, anon'),
      ('FUNCTION', 'public.get_portfolio_first_day(bigint)', 'EXECUTE', 'PUBLIC, anon'),
      ('FUNCTION', 'public.get_portfolio_history(bigint, integer)', 'EXECUTE', 'PUBLIC, anon')
    ) AS lines(kind, name, rights, roles)
     WHERE CASE kind WHEN 'TABLE' THEN to_regclass(name) IS NOT NULL ELSE to_regprocedure(name) IS NOT NULL END
  LOOP
    EXECUTE format('REVOKE %s ON %s %s FROM %s', line.rights, line.kind, line.name, line.roles);
  END LOOP;
END
$$;

-- The one thing a member may change in their profile. Taking UPDATE away from the
-- table above took this away as well (0031).
GRANT UPDATE (username) ON public.profiles TO authenticated;

-- 2. Triggers on auth.users. That table is Supabase's, so a dump leaves them out.
--    Without them a new member gets no profile, no portfolio and no username, and
--    cannot choose one.
CREATE OR REPLACE TRIGGER on_auth_user_created  -- 0004
AFTER INSERT ON auth.users
FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

CREATE OR REPLACE TRIGGER on_auth_user_confirmed  -- 0057
AFTER UPDATE OF email_confirmed_at ON auth.users
FOR EACH ROW WHEN (OLD.email_confirmed_at IS NULL AND NEW.email_confirmed_at IS NOT NULL)
EXECUTE FUNCTION public.handle_new_user();

CREATE OR REPLACE TRIGGER auth_events_users_trg  -- 0010
AFTER INSERT OR UPDATE OR DELETE ON auth.users
FOR EACH ROW EXECUTE FUNCTION public.log_auth_event_users();

-- 3. How long a request may take (0009). roles.sql has these too.
ALTER ROLE anon          SET statement_timeout = '3s';
ALTER ROLE authenticated SET statement_timeout = '8s';
ALTER ROLE service_role  SET statement_timeout = '60s';

-- 4. Pictures. The files stay behind in the old project, so make the place for
--    them and let the scraper fetch each one again.
DO $$
BEGIN
  IF to_regclass('storage.buckets') IS NOT NULL THEN
    INSERT INTO storage.buckets (id, name, public) VALUES ('product-images', 'product-images', true)
    ON CONFLICT (id) DO UPDATE SET public = true;
  END IF;
END
$$;
UPDATE public.products SET last_image_update = NULL WHERE last_image_update IS NOT NULL;

-- 5. The API reads the tables and the role settings again.
NOTIFY pgrst, 'reload schema';
NOTIFY pgrst, 'reload config';

COMMIT;

-- Every line has to say OK.
WITH checks(what, ok) AS (
  VALUES
    ('Sign-up, confirmation and account log work (3 triggers)',
     (SELECT count(*) = 3 FROM pg_trigger
       WHERE tgrelid = 'auth.users'::regclass AND tgenabled = 'O'
         AND tgname IN ('on_auth_user_created', 'on_auth_user_confirmed', 'auth_events_users_trg'))),
    ('Visitors cannot open the members'' tables',
     NOT EXISTS (
       SELECT 1 FROM unnest(ARRAY['auth_events', 'box_recipes', 'portfolio_holdings', 'portfolio_lots', 'portfolios',
                                  'profiles']) t
        WHERE has_table_privilege('anon', 'public.' || t, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE'))),
    ('Row level security is on',
     NOT EXISTS (
       SELECT 1 FROM pg_class
        WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' AND NOT relrowsecurity
          AND (has_table_privilege('anon', oid, 'SELECT, INSERT, UPDATE, DELETE')
               OR has_table_privilege('authenticated', oid, 'SELECT, INSERT, UPDATE, DELETE')))),
    ('There are products and prices',
     EXISTS (SELECT 1 FROM public.products) AND EXISTS (SELECT 1 FROM public.product_price_history))
)
SELECT what AS "check", CASE WHEN ok THEN 'OK' ELSE 'WRONG' END AS result FROM checks;
