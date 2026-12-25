-- Migration: a box recipe that is saved twice by accident stays one recipe.
--
-- When the answer to "save this recipe" got lost on the way back, the visitor
-- pressed Save again and got a second, identical recipe. The page now names
-- each new recipe with a random key and sends the same key with every attempt.
-- The unique index makes the second insert fail with 23505, and
-- POST /api/box-recipes then updates the recipe that is already there. Same
-- design as portfolio_holdings.client_idempotency_key (0003).
--
-- The code works before and after this file is applied: until the column
-- exists, the route saves without the key, as it does today.
--
-- Existing rows keep NULL and are outside the index. Nothing else changes: no
-- policy, grant or function. Idempotent.
--
-- verify_migration.py reports the ALTER TABLE as NOT VERIFIED (exit code 3).
-- Verification (expect one row: uuid, then a UNIQUE index on
-- (user_id, client_idempotency_key) with a WHERE clause):
--   SELECT (SELECT data_type FROM information_schema.columns
--            WHERE table_schema = 'public' AND table_name = 'box_recipes'
--              AND column_name = 'client_idempotency_key') AS column_type,
--          pg_get_indexdef('public.box_recipes_idem_uidx'::regclass) AS index_def;

ALTER TABLE public.box_recipes
  ADD COLUMN IF NOT EXISTS client_idempotency_key uuid;

CREATE UNIQUE INDEX IF NOT EXISTS box_recipes_idem_uidx
  ON public.box_recipes (user_id, client_idempotency_key)
  WHERE client_idempotency_key IS NOT NULL;
