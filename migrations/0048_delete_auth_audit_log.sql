-- Migration: delete_my_account() also removes the account's rows from the
-- auth service's own log, so that the email address is gone too.
--
-- Supabase Auth writes a row to auth.audit_log_entries for every sign-up,
-- sign-in, sign-out, password reset and password change. Its JSON payload holds
-- the email address (actor_username) and the row holds the IP address. The
-- table has no foreign key to auth.users, so deleting the account left all of
-- it behind, while /privacy said that no email address is kept.
--
-- What stays is public.auth_events: the user id and the name of the event.
--
-- 1. delete_my_account(): the 0010 body plus the DELETE on the log. If that
--    DELETE is ever refused (Supabase owns the table and may change its
--    grants), the account is still deleted and the reason goes to the Postgres
--    log as a WARNING: nobody may be stuck with an account they want gone.
-- 2. Once: remove the rows of accounts that no longer exist. This statement is
--    not guarded on purpose. If it fails, step 1 would not work either, and
--    whoever applies this file must know.
--
-- Safe before or after the matching frontend deploy: the signature does not
-- change. Idempotent.
--
-- Verification (expect 0, and 0 again after an account is deleted):
--   SELECT count(*) FROM auth.audit_log_entries a
--    WHERE coalesce(a.payload->'traits'->>'user_id', a.payload->>'actor_id') ~ '[1-9a-f]'
--      AND NOT EXISTS (SELECT 1 FROM auth.users u
--                       WHERE u.id::text = coalesce(a.payload->'traits'->>'user_id', a.payload->>'actor_id'));

CREATE OR REPLACE FUNCTION public.delete_my_account()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  caller uuid := auth.uid();
BEGIN
  IF caller IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = '28000';
  END IF;

  INSERT INTO public.auth_events (user_id, event)
    VALUES (caller, 'account_deletion_requested');

  BEGIN
    -- "traits.user_id" names the account when somebody else, such as an
    -- administrator, acted on it.
    DELETE FROM auth.audit_log_entries
     WHERE payload->>'actor_id' = caller::text
        OR payload->'traits'->>'user_id' = caller::text;
  EXCEPTION WHEN insufficient_privilege OR undefined_table OR undefined_column THEN
    RAISE WARNING 'delete_my_account: auth log not cleaned: %', SQLERRM;
  END;

  DELETE FROM auth.users WHERE id = caller;
END
$$;

REVOKE ALL    ON FUNCTION public.delete_my_account() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.delete_my_account() TO authenticated;

-- The all-zero id is the auth service itself, not a deleted account.
DELETE FROM auth.audit_log_entries a
 WHERE coalesce(a.payload->'traits'->>'user_id', a.payload->>'actor_id') ~ '[1-9a-f]'
   AND NOT EXISTS (
     SELECT 1 FROM auth.users u
      WHERE u.id::text = coalesce(a.payload->'traits'->>'user_id', a.payload->>'actor_id')
   );
