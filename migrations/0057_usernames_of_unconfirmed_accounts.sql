-- Migration: an account that was never confirmed does not keep a username.
--
-- Why:
-- - The profile, and with it the username, is stored at sign-up, before the
--   email address is confirmed (0004). Someone who mistyped the address and
--   signed up again with the right one was refused, because the first account
--   held the name for good.
-- - handle_new_user() failed on a name that was taken, and the whole sign-up
--   with it. For an address that has an account the auth service creates
--   nothing and answers "ok". So a taken name told anyone who asked whether an
--   address has an account.
--
-- What:
-- 1. Whoever takes a name, at sign-up or on /account, gets it from an account
--    that was never confirmed. That account keeps everything else, and can
--    choose a new name once it is confirmed. A confirmed account keeps its name.
-- 2. handle_new_user() never fails because of a name. If a confirmed account
--    holds it, or it breaks profiles_username_format, the new profile has none.
-- 3. is_username_free(text) answers whether a name can be had in that sense.
--    /api/auth/sign-up asks before it signs anybody up. It runs as anon, so
--    anon may call it. It says nothing about addresses.
--
-- The site works before and after this file. Idempotent.
--
-- Verification (expect: t t f f):
--   SELECT has_function_privilege('anon', 'public.is_username_free(text)', 'EXECUTE'),
--          EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'profiles_take_username_trg'
--                     AND tgrelid = 'public.profiles'::regclass),
--          has_function_privilege('anon', 'public.handle_new_user()', 'EXECUTE'),
--          has_function_privilege('authenticated', 'public.take_unconfirmed_username()', 'EXECUTE');

-- ============================================================
-- 1. A name moves away from an account that was never confirmed
-- ============================================================

CREATE OR REPLACE FUNCTION public.take_unconfirmed_username()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.profiles p
     SET username = NULL
    FROM auth.users u
   WHERE p.username = NEW.username
     AND p.id <> NEW.id
     AND u.id = p.id
     AND u.email_confirmed_at IS NULL;
  RETURN NEW;
END
$$;

REVOKE ALL ON FUNCTION public.take_unconfirmed_username() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS profiles_take_username_trg ON public.profiles;
CREATE TRIGGER profiles_take_username_trg
BEFORE INSERT OR UPDATE OF username ON public.profiles
FOR EACH ROW WHEN (NEW.username IS NOT NULL)
EXECUTE FUNCTION public.take_unconfirmed_username();

-- ============================================================
-- 2. A sign-up never fails because of a name
-- ============================================================

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- Twice: when two people sign up with one name at the same moment, the
  -- second waits for the first and is refused, but may take the name then.
  FOR attempt IN 1..2 LOOP
    BEGIN
      INSERT INTO public.profiles (id, email, username)
      VALUES (NEW.id, NEW.email, NEW.raw_user_meta_data->>'username')
      ON CONFLICT (id) DO NOTHING;
      RETURN NEW;
    EXCEPTION WHEN unique_violation OR check_violation THEN
      NULL;
    END;
  END LOOP;

  INSERT INTO public.profiles (id, email)
  VALUES (NEW.id, NEW.email)
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END
$$;

-- As in 0006. CREATE OR REPLACE keeps it; this is for a database without 0006.
REVOKE ALL ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;

-- ============================================================
-- 3. Can this name be had?
-- ============================================================

CREATE OR REPLACE FUNCTION public.is_username_free(p_username text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT NOT EXISTS (
    SELECT 1
      FROM public.profiles p
      JOIN auth.users u ON u.id = p.id
     WHERE p.username = p_username
       AND u.email_confirmed_at IS NOT NULL
  );
$$;

REVOKE ALL ON FUNCTION public.is_username_free(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_username_free(text) TO anon, authenticated;
