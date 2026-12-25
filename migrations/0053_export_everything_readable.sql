-- Migration: the data export holds everything we keep about a person, in words
-- they can read (bugs auth-18, import-20 and import-21).
--
-- /account and /privacy offer a copy of the records we hold. The file missed
-- the account events, the sign-in log and the open sessions, a saved recipe had
-- prices without a currency, and holdings and packs named no product: only
-- "product_id": 11.
--
-- export_my_data() now returns, for the caller only:
--   exported_at, user_id
--   profile          as before
--   account          the sign-in side: email address, when it was confirmed,
--                    last sign-in, and the details of the sign-up
--   portfolios       every holding with its product, set, type, version, link,
--                    and the price in the currency it was paid in
--   box_recipes      with currency, and with the set's name in every pack
--   account_events   public.auth_events, with this export as the newest one
--   sign_in_log      auth.audit_log_entries. When somebody else acted on the
--                    account, their email and IP address are left out
--   sessions         the open sessions with their times. The user agent and IP
--                    address are as Supabase recorded them: people sign in
--                    through our server, so they are often the server's
-- Never included: the password hash and any token.
--
-- Every key of 0024 is still there under its old name.
--
-- The auth schema belongs to Supabase, which may change it. If the log or the
-- sessions cannot be read, the rest is exported and that part says so.
--
-- Order: the function reads purchase_currency through to_jsonb(), so this file
-- works before and after 0051. Apply it after 0036: 0036 does nothing then,
-- because the key it adds is here. Safe before or after the frontend deploy: the
-- signature and the grants do not change. Idempotent.
--
-- For later migrations that replace this function (WP34's 0044 and WP35's 0045
-- as written would drop most keys): start from this body. The test
-- tests/test_export_my_data.py fails when a key is lost.
--
-- Verification (expect: v, t, f, t, 0):
--   SELECT p.provolatile, p.prosecdef,
--          has_function_privilege('anon', p.oid, 'EXECUTE'),
--          has_function_privilege('authenticated', p.oid, 'EXECUTE'),
--          (SELECT count(*) FROM unnest(ARRAY['currency', 'account_events', 'sign_in_log', 'sessions', 'product_name']) k
--            WHERE position(quote_literal(k) IN p.prosrc) = 0)
--     FROM pg_proc p WHERE p.oid = 'public.export_my_data()'::regprocedure;

CREATE OR REPLACE FUNCTION public.export_my_data()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  caller uuid := auth.uid();
  unread constant text := 'We could not read this part. Ask us for it: the address is on the privacy page.';
  result jsonb;
  log    jsonb;
  open_sessions jsonb;
BEGIN
  IF caller IS NULL THEN
    RAISE EXCEPTION 'not authenticated' USING ERRCODE = '28000';
  END IF;

  -- First, so that the export lists itself.
  INSERT INTO public.auth_events (user_id, event)
    VALUES (caller, 'data_exported');

  SELECT jsonb_build_object(
    'exported_at', now(),
    'user_id', caller,
    'profile', (
      SELECT jsonb_build_object(
        'id', id,
        'username', username,
        'email', email,
        'created_at', created_at,
        'updated_at', updated_at
      )
      FROM public.profiles WHERE id = caller
    ),
    'account', (
      SELECT jsonb_build_object(
        'email', u.email,
        'email_confirmed_at', u.email_confirmed_at,
        'created_at', u.created_at,
        'last_sign_in_at', u.last_sign_in_at,
        'sign_up_details', u.raw_user_meta_data
      )
      FROM auth.users u WHERE u.id = caller
    ),
    'portfolios', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', p.id,
        'name', p.name,
        'created_at', p.created_at,
        'updated_at', p.updated_at,
        'holdings', COALESCE((
          SELECT jsonb_agg(jsonb_build_object(
            'id', h.id,
            'product_id', h.product_id,
            'product_name', concat_ws(' ', s.name, t.label, '(' || nullif(pr.variant, '') || ')'),
            'set', s.name,
            'product_type', t.label,
            'version', pr.variant,
            'product_url', 'https://www.pokefin.ca/product/' || h.product_id,
            'quantity', h.quantity,
            'purchase_price', COALESCE((to_jsonb(h)->>'purchase_price_native')::numeric, h.purchase_price_usd::numeric),
            'purchase_currency', COALESCE(to_jsonb(h)->>'purchase_currency', 'USD'),
            'purchase_price_usd', h.purchase_price_usd,
            'purchase_date', h.purchase_date,
            'notes', h.notes,
            'created_at', h.created_at,
            'updated_at', h.updated_at,
            'lots', COALESCE((
              SELECT jsonb_agg(jsonb_build_object(
                'id', l.id,
                'quantity', l.quantity,
                'purchase_price_usd', l.purchase_price_usd,
                'purchase_date', l.purchase_date,
                'notes', l.notes,
                'created_at', l.created_at
              ) ORDER BY l.id)
              FROM public.portfolio_lots l WHERE l.holding_id = h.id
            ), '[]'::jsonb)
          ) ORDER BY h.purchase_date, h.id)
          FROM public.portfolio_holdings h
          LEFT JOIN public.products pr ON pr.id = h.product_id
          LEFT JOIN public.sets s ON s.id = pr.set_id
          LEFT JOIN public.product_types t ON t.id = pr.product_type_id
          WHERE h.portfolio_id = p.id
        ), '[]'::jsonb)
      ) ORDER BY p.id)
      FROM public.portfolios p WHERE p.user_id = caller
    ), '[]'::jsonb),
    'box_recipes', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id', id,
        'name', name,
        'retail_price', retail_price,
        'promo_value', promo_value,
        'currency', currency,
        'packs', CASE WHEN jsonb_typeof(packs) = 'array' THEN COALESCE((
          SELECT jsonb_agg(
            CASE WHEN jsonb_typeof(pack) = 'object'
              THEN pack || jsonb_build_object('set', (SELECT s.name FROM public.sets s WHERE s.id::text = pack->>'set_id'))
              ELSE pack END
            ORDER BY place)
          FROM jsonb_array_elements(packs) WITH ORDINALITY AS e(pack, place)
        ), '[]'::jsonb) ELSE packs END,
        'share_code', share_code,
        'is_public', is_public,
        'created_at', created_at,
        'updated_at', updated_at
      ) ORDER BY id)
      FROM public.box_recipes WHERE user_id = caller
    ), '[]'::jsonb),
    'account_events', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'event', event,
        'details', metadata,
        'created_at', created_at
      ) ORDER BY id)
      FROM public.auth_events WHERE user_id = caller
    ), '[]'::jsonb)
  ) INTO result;

  BEGIN
    -- "traits.user_id" names the account when somebody else, such as an
    -- administrator, acted on it (same rows as delete_my_account(), 0048).
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'action', a.payload->>'action',
        'by_you', a.payload->>'actor_id' = caller::text,
        'email', CASE WHEN a.payload->>'actor_id' = caller::text THEN a.payload->>'actor_username' END,
        'ip_address', CASE WHEN a.payload->>'actor_id' = caller::text THEN nullif(a.ip_address, '') END,
        'created_at', a.created_at
      ) ORDER BY a.created_at), '[]'::jsonb)
      INTO log
      FROM auth.audit_log_entries a
     WHERE a.payload->>'actor_id' = caller::text
        OR a.payload->'traits'->>'user_id' = caller::text;
  EXCEPTION WHEN insufficient_privilege OR undefined_table OR undefined_column THEN
    RAISE WARNING 'export_my_data: auth log not read: %', SQLERRM;
    log := to_jsonb(unread);
  END;

  BEGIN
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'user_agent', s.user_agent,
        'ip_address', host(s.ip),
        'signed_in_at', s.created_at,
        'last_used_at', COALESCE(s.refreshed_at AT TIME ZONE 'utc', s.updated_at)
      ) ORDER BY s.created_at), '[]'::jsonb)
      INTO open_sessions
      FROM auth.sessions s
     WHERE s.user_id = caller;
  EXCEPTION WHEN insufficient_privilege OR undefined_table OR undefined_column THEN
    RAISE WARNING 'export_my_data: sessions not read: %', SQLERRM;
    open_sessions := to_jsonb(unread);
  END;

  RETURN result || jsonb_build_object('sign_in_log', log, 'sessions', open_sessions);
END
$$;

REVOKE EXECUTE ON FUNCTION public.export_my_data() FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.export_my_data() TO authenticated;
GRANT  EXECUTE ON FUNCTION public.export_my_data() TO service_role;
