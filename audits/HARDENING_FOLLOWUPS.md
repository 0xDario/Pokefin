# Pokefin Hardening — Manual Follow-ups Status

The code commits on `claude/security-vulnerability-analysis-LT3JQ`
land the file-level fixes (RLS migrations, security headers,
middleware, SSR cookies, account-delete RPC, CSRF gate, defense-in-
depth filters, CSPRNG share codes). A few items can't be fixed from
the repo alone and require dashboard/infra configuration.

Status snapshot (2026-05-27):
- Completed: sections 1 (all migrations 0001-0013 applied to prod),
  2 (except leaked-password toggle), 3, 4 (in-memory rate limiter
  shipped), 5 (privacy page + data export shipped).
- Deferred by plan: leaked-password protection (Supabase Pro+ feature),
  Upstash upgrade path noted but not required for current scale.
- Remaining optional work: section 6 (manual curl/SQL verification),
  section 7 (rotate scraper key, optional Sentry DSN, review privacy
  copy, confirm CI on next PR).

## 1. Apply the new migrations to production (done)

Applied in production via Supabase MCP in numeric order. They are
idempotent and safe to re-run.

```bash
supabase db push                  # or paste each file in the SQL editor
# Files (in order):
#   migrations/0001_enable_rls_and_policies.sql                 (applied)
#   migrations/0002_account_deletion.sql                        (applied)
#   migrations/0003_integrity_constraints.sql                   (applied)
#   migrations/0004_handle_new_user_trigger.sql                 (applied)
#   migrations/0005_box_recipes_share_code_hardening.sql        (applied)
#   migrations/0006_function_execute_grants_hardening.sql       (applied)
#   migrations/0007_search_path_hardening.sql                   (applied)
#   migrations/0008_box_recipes_rls_hardening.sql               (applied)
#   migrations/0009_db_resource_guards.sql                      (applied)
#   migrations/0010_audit_log.sql                               (applied)
#   migrations/0011_export_my_data.sql                          (applied)
#   migrations/0012_advisor_followups.sql                       (applied)
#   migrations/0013_revoke_anon_on_user_tables.sql              (applied)
```

Verification queries were run and passed for RLS/policies, constraints,
and function presence/grants.

```sql
-- Every public table should have rls_on = t and policy_count >= 1.
SELECT tablename,
       rowsecurity AS rls_on,
       (SELECT count(*) FROM pg_policies p
        WHERE p.schemaname = t.schemaname AND p.tablename = t.tablename) AS policy_count
  FROM pg_tables t
 WHERE schemaname = 'public'
 ORDER BY tablename;
```

```sql
-- delete_my_account exists and is granted to authenticated only
SELECT proname, prosecdef, pg_get_userbyid(proowner) AS owner
  FROM pg_proc WHERE proname IN ('delete_my_account','get_shared_recipe','handle_new_user');
```

If `0003_integrity_constraints.sql` fails on `purchase_date <= current_date`
because pre-existing rows already violate it, fix the offending rows
first (`SELECT id, purchase_date FROM portfolio_holdings WHERE purchase_date > current_date`)
and rerun.

## 2. Supabase dashboard settings (mostly done)

These are configured in the project dashboard (not in code):

| Setting | Where | Required value | Status | Audit ref |
|---|---|---|---|---|
| Site URL | Auth → URL Configuration | `https://pokefin.ca` | Done | M-3 |
| Redirect URLs allowlist | Auth → URL Configuration | `https://pokefin.ca/auth/callback**`, `https://www.pokefin.ca/auth/callback**` (+ `http://localhost:3000/auth/callback**` for dev) | Pending (WP02 owner action 2) | M-3, L-1 |
| Captcha protection | Auth → Configuration → Attack Protection → Bot and Abuse Protection | Enable Turnstile, paste secret. App requires a token on sign-in, sign-up and forgot-password (WP02; closes the forgot-password part of audits/authentication-flow.md F-12); Supabase is the only verifier | Done | H-5, L-3 |
| Leaked password protection | Auth → Configuration → Attack Protection | Enable HIBP check | Deferred (Supabase Pro+ only) | L-2 |
| Minimum password length and requirements | Auth → Configuration → Password Security | 12, with lowercase, uppercase, digits and symbols (app enforces the same rule since WP02: `app/lib/validation.ts` `passwordProblem`; change both together) | Done | L-2 |
| Require current password on password change | Auth → Providers → Email (or Sign In / Providers → Email) | On; fallback: "Secure password change". `/api/auth/update-password` now checks the current password itself, so this is a second lock, for anyone who calls Supabase directly | Pending (WP02 owner action 6) | F078 |
| Rate limits | Auth → Rate Limits | Defaults are conservative — verify. "Rate limit for sending emails" counts for the whole site, and every sign-up and reset link needs one (see section 2b). The others count per address, and to Supabase all visitors have our server's. Emails: 100 an hour. In 5 minutes: 1500 sign-ins and token refreshes, 300 token verifications, 300 sign-ups, recoveries and resends | Done (2026-12-28) | H-5 |
| Email server | Auth → Emails → SMTP Settings | Resend: sender `noreply@pokefin.ca`, name `Pokéfin`, host `smtp.resend.com`, port `465`, user `resend`, password: an API key with "Sending access". The weekly backup has its own copy of the key: after a change, run `./run_backup.sh --setup`. `pokefin.ca` is verified there through its DNS at Cloudflare. The free plan sends 100 emails a day. With Supabase's own server the whole site gets 2 emails an hour | Done (2026-12-28) | |
| Email confirmation | Auth → Providers | Email confirmation enabled | Done | M-2 |
| Email templates | Auth → Email Templates | "Confirm signup" and "Reset password" as in section 2a, so that the links work on every device | Done (2026-12-24) | auth-1 |
| Email templates for what you send yourself | Auth → Email Templates | "Magic Link" and "Invite user" as in section 2a. The buttons "Send magic link" and "Invite user" in the dashboard send them | Done (2026-12-28) | newcomer-4 |
| Auth audit logs in the database | Auth → Audit Logs | Either value works. Off stops new rows in `auth.audit_log_entries`; migration 0048 removes an account's rows when it is deleted | Optional | auth-17 |

### 2a. Email templates (done)

Supabase's default emails link through Supabase with a code that only the
browser that asked for the email can use. Opened on a phone, a reset link fails,
and a confirmation link confirms the address but does not sign in. The templates
below link to `/auth/confirm`, which works in any browser. The app handles both
kinds. "Confirm signup" and "Reset password" are in place since 2026-12-24, "Magic
Link" and "Invite user" since 2026-12-28. When one changes, deploy the code first and
paste afterwards: a template must never link to a page that is not live yet.

The site never sends "Magic Link" and "Invite user", but the dashboard does, when you
press "Send magic link" or "Invite user" to help somebody. With Supabase's default
templates those links lead to the home page, signed out, without a word, and are
used up.

1. Supabase dashboard, Authentication, Email Templates.
2. Open "Confirm signup", replace the message body (source view) with the first
   block below and set the subject. Save.
3. Do the same for "Reset password", "Magic Link" and "Invite user" with the
   blocks that follow.
4. Check: ask for a reset link on a computer and open it on a phone. It should
   show "Reset your password" with one button, then the form.

**Confirm signup** (subject: `Confirm your email for Pokéfin`), from `frontend/emails/confirm-signup.html`:

```html
<h2>Confirm your email</h2>
<p>Someone, hopefully you, used this address to create a Pokéfin account. Open the link below, on any device, to confirm it.</p>
<p><a href="{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=email">Confirm your email</a></p>
<p>The link works once. If you did not ask for this, you can ignore this email.</p>
```

**Reset password** (subject: `Reset your Pokéfin password`), from `frontend/emails/reset-password.html`:

```html
<h2>Reset your password</h2>
<p>Someone, hopefully you, asked to reset the password of your Pokéfin account. Open the link below, on any device, to choose a new one.</p>
<p><a href="{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=recovery">Choose a new password</a></p>
<p>The link works once. If you did not ask for this, you can ignore this email. Your password stays the same.</p>
```

**Magic Link** (subject: `Sign in to Pokéfin`), from `frontend/emails/magic-link.html`:

```html
<h2>Sign in to Pokéfin</h2>
<p>Open the link below, on any device, to sign in to your Pokéfin account without a password.</p>
<p><a href="{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=email">Sign in to Pokéfin</a></p>
<p>The link works once. If you did not ask for this, you can ignore this email.</p>
```

**Invite user** (subject: `You are invited to Pokéfin`), from `frontend/emails/invite-user.html`:

```html
<h2>You are invited to Pokéfin</h2>
<p>We made a Pokéfin account for this address. Open the link below, on any device, to confirm it and sign in.</p>
<p><a href="{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=email">Accept the invitation</a></p>
<p>The account has no password yet. To sign in again later you need one: after you have opened the link above, <a href="{{ .SiteURL }}/auth/forgot-password">ask for a link to choose a password</a>. You can pick a username under Account Settings.</p>
<p>The link works once. If you did not expect this, you can ignore this email.</p>
```

An invited person has no password and no username. The email says how to get
both: "Forgot your password?" once, and Account Settings.

The Site URL must stay `https://pokefin.ca`: `{{ .SiteURL }}` is where the links
go. The browser suite sends exactly these files
(`frontend/e2e/auth-email-templates.test.mjs`), so change them there first.

The button is there on purpose. Mail scanners open every link in an email, and
would use up a link that worked by opening it.

### 2b. When an email is not sent

The auth service sends one email a minute to an address, and a limited number an
hour for the whole site. It answers with the same code for both, and only a real
account can meet the first. So sign-up, reset and "send the link again" answer
as if the email had been sent, and the pages say what to do when none arrives.
You hear of it in the log (and in Sentry, once it is on): the event is
`email_limit_reached`, and its message is `email rate limit exceeded` when the
hour's emails for the whole site are used up. A sign-up that meets that limit
has made no account. Raise the limit under Auth, Rate Limits.

## 3. Vercel environment variables (done)

| Variable | Value | Notes |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase project URL | Already set |
| `NEXT_PUBLIC_SUPABASE_KEY` | `sb_publishable_…` (modern publishable key) | Migrated from legacy `eyJ…` anon JWT 2026-05-27 |
| `NEXT_PUBLIC_SITE_URL` | `https://pokefin.ca` | Added in production |
| `SUPABASE_SERVICE_ROLE_KEY` | (not used by web tier) | Web app uses the publishable key; the scraper uses `sb_secret_…` via its own env file |

After redeploying, security headers were verified on `https://www.pokefin.ca`.

```bash
curl -sI https://pokefin.ca | grep -iE 'content-security-policy|strict-transport-security|x-frame-options|x-content-type-options|referrer-policy|permissions-policy'
```

All six headers should appear.

## 4. Rate limiting (shipped: in-memory limiter)

Implemented in `frontend/app/lib/rateLimit.ts` and wired into
`frontend/proxy.ts`. 180 req/min per IP for `/api/*` (a family or a shop
shares one address); 60 for `/auth/callback` and `/auth/confirm`; 10 req/min per IP per endpoint for `/api/auth/sign-in`,
`/api/auth/sign-up`, `/api/auth/update-password`, `/api/auth/forgot-password`,
`/api/auth/resend-confirmation` and `/api/account/*`. `/api/auth/sign-out` is
never limited: a refused sign-out would leave the account open.
The static auth pages (`/auth/login`, `/auth/signup`, `/auth/forgot-password`,
`/auth/reset-password`) are deliberately not limited: their page loads and
link prefetches must never lock a visitor out (review finding F077). Limit
state is per-instance (not durable across serverless cold starts), which is
the known tradeoff for shipping without an external account.

Requests that carry an expired session cookie have a limit of their own, 20
per minute and IP for `/api/*`, `/account` and `/portfolio` together, because
each makes our server ask Supabase for a new session. `/auth/callback` with a
code counts there too: it costs Supabase the same. Supabase counts those
requests per calling address, which is our server's, for all visitors together,
along with sign-ins: 30 at once, then 30 a minute by default. Above our limit
`/account` and `/portfolio` still open and ask for the session themselves, and
signing out works in the browser without Supabase. The button behind an email
link (`POST /auth/confirm`) has 5 per minute and IP, because Supabase checks 30
tokens at once and then 6 a minute, again for all visitors together.

These are Supabase's defaults. Since 2026-12-28 its limits are ten times higher
(section 2, "Rate limits"), so that a rush or somebody with several addresses cannot
use them up. Our own limits and the captcha stand in front of them.

Upgrade path: when scale or attacker volume justifies it, swap to
Upstash Redis:

```bash
cd frontend
npm install @upstash/ratelimit @upstash/redis
```

Then replace the call in `middleware.ts` with the Upstash limiter
keyed identically (`${routeClass}:${ip}`). Set
`UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` in Vercel.
Cloudflare WAF rate-limiting rules are an equivalent alternative
that needs no code change.

## 5. Privacy + GDPR (shipped)

- `/privacy` page lists data we collect, sub-processors, retention,
  and user rights (Art. 13/14).
- "Export my data" button on `/account` calls the new
  `POST /api/account/export`, which invokes the `export_my_data()`
  RPC (migration `0011`, now `0053`) and downloads a JSON of everything
  we hold about the account (Art. 15/20).
- Correction (2026-09-25 review, F020): the export RPC failed on every call
  until migration `0024`, because `0011` declared it `STABLE` while it
  inserts the `data_exported` audit row. No export succeeded before `0024`.
- Backups (since 2026-12-28): `run_backup.sh` makes an encrypted one every week and
  deletes each after 10 weeks. `/privacy` promises 90 days, so change both together
  (`tests/test_backup_database.py` compares them). It names Resend, which sends the
  site's emails, as a sub-processor.
- `auth_events` table populated by a trigger on `auth.users` (created
  / deleted / password_changed / email_confirmed) plus explicit
  `account_deletion_requested` and `data_exported` rows from the
  RPCs (Art. 33 prerequisite). Migration `0010`.

## 6. Manual verification curl/SQL suite

After deploying, run the testing guide from
`audits/comprehensive-security-report.md` §Testing Guide (T1–T11).
All probes should return the expected 401/403/429/redirect results.

## 7. Round-2 follow-ups

- **Migration 0057_usernames_of_unconfirmed_accounts: applied (2026-12-27, via Supabase MCP).** An
  account that was never confirmed no longer keeps a username: whoever signs up
  with it, or chooses it on `/account`, gets it. When the first account is
  confirmed after all, it gets the name back, unless a confirmed account has it
  by then. `handle_new_user()` does not fail
  because of a name any more, so a sign-up with a taken name no longer tells
  whether an address has an account. `is_username_free(text)` is SECURITY DEFINER
  and may be called by anon on purpose (`/api/auth/sign-up` asks it first); it
  says only whether a confirmed account has the name. The check in its header
  returned t t t f f. Tested in `frontend/e2e/usernames.test.mjs`.
- **Migration 0048_delete_auth_audit_log: applied (2026-12-24, via Supabase MCP).** `delete_my_account()`
  also deletes the account's rows in `auth.audit_log_entries`, which hold the
  email address, and the file removes the rows of accounts that are already gone.
  The check in its header returned 0. `/privacy` states the result. A later migration that redefines
  `delete_my_account()` must keep that DELETE.
- **Session handling, rules that later work must keep.** Supabase clients on the
  server come from `routeSupabase.ts` or `requestSupabase.ts` only: their `fetch`
  (`authFetch.ts`) has a time limit and keeps the session cookies when a renewal
  gets no real answer. `proxy.ts` checks the session for `/account` and
  `/portfolio` alone; every route renews it by itself. Routes that change or hand
  out an account's data call `requireRouteUser(supabase, request)`, and the page
  sends `accountHeaders()` from `useAuth()`, so that a tab showing one account
  never acts on another one.
- **Signed-in data ran as anon (review 2026-09-25, F001), fixed.**
  After fec21dc made every session cookie HttpOnly, the browser Supabase
  client (app/lib/supabase.ts) could no longer see the session, so its
  profiles/portfolios/box_recipes queries ran as anon and RLS rejected them
  (401/42501 in edge logs). The profile read now happens in GET /api/auth/me
  and the username write in PATCH /api/profile, both on the cookie-backed
  route client. Portfolio reads and writes now go through /api/portfolio,
  /api/portfolio/holdings, /api/portfolio/holdings/[id] and
  /api/portfolio/import (WP05). Portfolio history now comes from GET
  /api/portfolio/history (RPC get_portfolio_history, migration 0029, WP10).
  Box recipes go through /api/box-recipes
  and /api/box-recipes/[id] (WP06); only the public get_shared_recipe lookup
  stays on the anonymous client. The earlier "web app verified end-to-end in
  incognito" note predates fec21dc; re-verify a signed-in session.
- **Migrations 0050_box_recipes_idempotency_key, 0051_portfolio_purchase_currency
  and 0052_portfolio_first_day: applied (2026-12-25, via Supabase MCP, as one
  migration named `0050_0051_0052_recipe_key_and_purchase_currency`).** 0050 makes a
  repeated save of the same new recipe return the first one. 0051 keeps the currency and the price a holding was bought in
  (`purchase_currency`, `purchase_price_native`), with the names and the trigger
  of WP36 but reading `exchange_rates`, because `fx_daily` does not exist yet.
  Differences from WP36: `purchase_price_native` is NULL for a USD price, a
  purchase before the first known rate (2025-07-04) uses that rate instead of
  being refused, and `portfolio_lots` is unchanged. All conversion on the site is
  in `app/lib/purchaseCurrency.ts`. `export_my_data()` returns the
  two columns from 0053 on. 0052 lets the
  chart's ALL range start at the first priced day. The site works before and
  after both: until 0051, a price in CAD is refused with a message and costs in
  CAD use today's rate, with a note.
- **Migration 0053_export_everything_readable: applied (2026-12-25, via Supabase
  MCP); 0036_export_includes_box_recipe_currency is not needed any more.** 0036 is
  WP38 step 2 as written, and does nothing after 0053. 0053 replaces `export_my_data()` with a full body: recipe currency,
  the price of a holding in the currency it was paid in, the names of products
  and sets, the account events, the caller's part of `auth.audit_log_entries`,
  and their open sessions. It works before and after 0051. The bodies in the
  specs of WP34 (0044) and WP35 (0045) would drop most of these keys: start from
  0053's body instead. `tests/test_export_my_data.py` fails when a key is lost.
- **Migration 0031_user_table_write_limits: applied (2026-12-24, via Supabase MCP)** (WP21, review
  finding F133). A signed-in user can only change their own username, cannot
  write the unused `portfolio_lots`, and is limited to 1,000 holdings and 100
  recipes. Requests sent straight to PostgREST are covered too. Unlike WP21's
  text, the caps raise 54000 instead of 23514, so that
  `app/lib/rowLimits.ts` can say what is wrong, and an advisory lock makes them
  exact under parallel requests. Tested in `frontend/e2e/write-limits.test.mjs`.
- **Migration 0030: applied (2026-12-24, via Supabase MCP)** (WP16, review finding F083). Adds
  `products_usd_price_sane` and `product_price_history_usd_price_sane`
  (usd_price below 1000000, products also above 0) and the scraper-only
  table `product_price_pending` (RLS on, no policies, no anon or
  authenticated privileges). Block 1 of
  `audits/remediation/sql/pipeline-owner-checks.sql` returned no rows before. The
  scraper runs with or without it.
- **WP16 and WP38 step 16 as built.** Where WP16's text and the December 2026
  bug list differ, the code follows the bug list: a price older than 14 days
  is not recorded, a refused request never falls back to a weekly price,
  pictures come from TCGplayer's image server with Chrome as the fallback, and
  `update_prices` raises `PriceRunError` when a run collected too little. The
  history writer is `_record_price_history` (it also reconciles a same-day
  retry), not WP16's `_insert_price_history_row`; WP21 step 8 should wrap that
  one. `scraper_db.py` does not exist yet, so WP38's `pg_db` branches are left
  for WP21.
- **WP38 step 18 as built.** `update_shopify_skus.py` does not use the variant
  points of step 18: they gave an Elite Trainer Box with a named variant the
  Booster Box SKU. `match_score` compares words instead: a listing must name the
  SKU's set and full product type, and a listing that fits no SKU, or several
  equally well, keeps the SKU it has. Do not bring `detect_variant` back.
- **Migration 0056 applied (2026-12-24, via Supabase MCP).** Adds
  `products_one_name_per_product_uidx`: two active products of the same set and
  type need different variants. Products 344, 358, 360 and 369 got theirs the
  same day. Also revokes EXECUTE on the unused SECURITY DEFINER function
  `get_price_history_deduplicated` from PUBLIC, anon and authenticated; 0012
  had only revoked it from anon, which PUBLIC's grant made ineffective.
- **Migrations 0027, 0028 and 0029: applied (2026-12-24, via Supabase MCP)**
  (WP10, review findings F148, F142, F145). 0027 re-defines `get_market_product_volume_metrics`
  (`day_freshness` and `latest_listings` become one index probe per product;
  output proved identical). 0028 makes `get_market_product_metrics`,
  `get_market_product_summaries` and `get_set_analytics` cheap, adds the helper
  `get_market_product_returns` and the index
  `product_price_history_product_recorded_price_idx`. **The metrics function it
  replaces is not the one in 20260506:** production runs a rewrite applied on
  2026-05-08 and never committed, now saved in
  `audits/remediation/sql/WP10-live-metrics-20260508.sql`. Compared with that
  live body on production-size data (328 products, 169k prices, production's
  planner settings), median per call: summaries 220 to
  9 ms (290k to 8k buffers), set analytics 249 to 61 ms (291k to 11k), metrics
  192 to 60 ms (123k to 10k), volume 52 to 27 ms. Slowest of 16 parallel anon
  calls: summaries 1.45 to 0.12 s, set analytics 1.35 to 0.42 s. 0028 also adds the return-anchor
  age rule: a 7D or 1M return is NULL when its lookback price is more than 7
  days older than the target date, a 3M, 6M or 1Y return when it is more than
  14 days older (tolerances named in the 0028 header; WP25 and
  /methodology#returns use the same rule). Nothing else changes. Before and
  after applying, run `audits/remediation/sql/WP10-live-vs-new-readonly.sql`:
  every `*_missing`, `*_unexplained` and `*_differing` column must be 0, or
  stop. The live max drawdown and 1Y trend cover current_date - 366, one day
  more than 20260506 said, and 0028 keeps that. After applying, run
  `VACUUM (ANALYZE) public.product_price_history;` once, on its own, so the new
  index can answer without visiting the table. 0029 adds
  `get_portfolio_history(bigint, integer)`, SECURITY INVOKER, not executable
  by anon. Result of the
  read-only check just before applying: metrics_missing 0, metrics_unexplained 0,
  returns_blanked 9 (4 products, 1 of them visible), summaries_missing 0,
  summaries_unexplained 0, sets_missing 0, sets_unexplained 0, volume_missing 0,
  volume_differing 0. VACUUM (ANALYZE) was run after it. In production, summaries
  went from 472 to 76 ms and set analytics from 453 to 135 ms. The
  in-browser fallback for the portfolio chart is gone since then.
- **Open (review F080, clustered into F142): market RPCs still compute on
  read and stay executable by anon.** 0028 bounds each call's cost, which
  removes the amplification that grew with history, but nothing limits how
  often anyone with the public key calls them. Not scheduled in the
  remediation plan. The durable fix, in this order: (1) `main.py` (as
  service_role) writes a per-product metrics table at the end of each run;
  (2) `get_market_product_summaries` and `get_set_analytics` read that table,
  or become SECURITY DEFINER with a pinned search_path; (3) only then REVOKE
  EXECUTE on `get_market_product_metrics` and `get_market_product_returns` FROM
  PUBLIC, anon, authenticated.
  Revoking it earlier makes every anon call to `get_market_product_summaries`
  fail with a permission error (the server and the browser both call it as
  anon). Never revoke `get_market_product_summaries` or `get_set_analytics`
  from anon while the site calls them with the publishable key. Revisit if
  the Postgres logs show statement timeouts on these functions after 0028.
- **Migrations 0037, 0054 and 0055: applied (2026-12-25, via Supabase MCP, as one
  migration named `0037_0054_0055_market_data_windows_and_scores`)** (market figures). 0037 ends the
  sales windows on the last complete day, gives no total over a day without a
  figure (the first and last day of a window included), and no prior window
  until both 30-day windows are complete. 0054 measures `return_1d` from yesterday's price,
  and only once today's exists, gives no return while the newest price is itself
  the one it would start from, starts the 1-year drawdown and trend at the
  1-year return's anchor, and gives a product with one or two prices no
  drawdown or volatility of 0%. 0055 leaves a missing return out of a set's scores.
  Result of `audits/remediation/sql/market-data-live-vs-new-readonly.sql` on
  production just before: every row marked "must be 0" was 0. What changed, for
  323 priced products: 254 returns of 0.00% for one day are blank until the day's
  price is in, units sold in 7 days went from 13,387 to 17,342 and in 30 days from
  93,986 to 99,569, five volume trends are withheld, and eight sets moved by at
  most two ranks. The browser, the server fallbacks and the SQL
  now share the return-anchor rule: at most 7 days before the target date for
  7D and 1M, 14 days for 3M, 6M and 1Y, and exactly the day before for 1D
  (`returnAnchorToleranceDays` in `frontend/app/lib/marketMath.ts`, which closes
  WP18's open point). WP25's `ret_1d` allows 3 days and should follow this.
- **Migration 0026_box_recipes_sharing_and_currency: applied to production
  2026-12-24** (WP06), ahead of the code that needs it. It shares its number with 0026_sets_era_number.sql, which is
  already applied; the two are independent. Input for WP21's baseline: the
  `currency` column, three CHECK constraints and the share code trigger.
- **Migrations 0008–0014 applied** (2026-05-27, via Supabase MCP).
  Advisor re-run confirms all critical issues resolved; remaining
  warnings are intentional (reference-table anon SELECT, definer
  functions with internal scoping, Pro+ leaked-password toggle).
- **Migration 0024 applied (2026-12-24, via Supabase MCP); 0025 not needed in
  production** (WP01, review findings F020 and F134). 0024 re-creates
  `export_my_data()` without `STABLE` (the `data_exported` audit INSERT made
  every call fail) and revokes EXECUTE from PUBLIC and anon. 0025 creates
  `portfolio_holdings_portfolio_id_idx` and `portfolio_lots_holding_id_idx`
  only where no equivalent btree index exists. Production already has
  `idx_holdings_portfolio_id` and `idx_lots_holding_id`, so it would do nothing.
- **Migration 0022 applied** (2026-08-10, via Supabase MCP). Extends the
  staleness guard to the supply metrics: active_listings,
  total_quantity_available and lowest_listing_price go NULL when the newest
  listings snapshot is more than 3 days old, while listings_snapshot_date is
  kept so callers can still report when data was last collected. Mirrored by
  isListingsSnapshotFresh() in frontend/app/lib/marketPulse.ts, which guards
  the /product/[id] path (it queries product_listings_history directly rather
  than through the RPC). Validated on scratch Postgres; no change to current
  output (306/306 products same-day fresh).
- **Migration 0021 applied** (2026-07-27, via Supabase MCP). Measures
  daily freshness from buckets that carry a real quantity (a run of
  NULL-quantity rows was faking freshness and publishing stale partial
  sums), and requires all four weekly buckets before scaling the
  prior-window fallback by 30/28. A/B'd on scratch Postgres against the
  previous function: the stale case went 30d=66 -> NULL, the 3-of-4
  weekly case went prior=225 -> NULL. No change to current output.
- **Migrations 0019–0020 applied** (2026-07-27, via Supabase MCP).
  0019 rejects window totals containing an interior hole (a skipped bucket
  or partial upsert would otherwise publish as a complete window); 0020
  extends the same count-versus-span rule to the prior-30d window, which
  is the volume-trend denominator. Both validated on a scratch Postgres 17
  (healthy / gapped / young / NULL-quantity products) before application;
  neither changed current output.
- **Migrations 0017–0018 applied** (2026-07-24, via Supabase MCP).
  0017 replaces the prior-30d `GREATEST(day, week)` with a coverage test;
  0018 adds the staleness guard so the volume RPC and the frontend agree
  about what "no data" means. Both are `CREATE OR REPLACE` of
  `get_market_product_volume_metrics()` with an unchanged RETURNS TABLE
  shape, validated on a scratch Postgres 17 before application.
- **Migrations 0015–0016 applied** (2026-07-06, via Supabase MCP).
  Adds `product_sales_history` / `product_listings_history` (public
  read-only history tables, scraper-written) and the
  `get_market_product_volume_metrics()` RPC (invoker, search_path
  pinned). Advisor re-run: no new findings beyond the intentional
  reference-table anon SELECT pattern. One-time volume backfill run
  the same day (22,986 rows).
- **Optional**: create a Sentry project, add `NEXT_PUBLIC_SENTRY_DSN`
  to Vercel (and `SENTRY_AUTH_TOKEN` + `SENTRY_ORG` + `SENTRY_PROJECT`
  if you want source-map upload), then redeploy. Since WP17 the DSN
  switches on server, edge and browser reporting (instrumentation.ts,
  instrumentation-client.ts), the logger's error helpers report to Sentry,
  and next.config.ts adds the DSN's ingest origin to CSP `connect-src`
  and sends CSP violation reports to the project's security endpoint.
  app/lib/sentryScrub.ts decides what every runtime may send: no cookies,
  request bodies, query strings, local variables or database values, and only
  three request headers. Sentry SDK 11 collects all of those by default, so
  use its `sentryPrivacyOptions` in any new `Sentry.init`, and keep Sentry's
  server-side Data Scrubbing on as well. All of it is inert until the DSN
  is set, and a DSN added later only takes effect after a redeploy (it is
  read at build time).
- **Scraper key migration completed** (2026-05-27):
  - JWT signing key migrated symmetric HS256 → asymmetric ECC P-256
    (HS256 retained as standby for the rollback window).
  - New publishable / secret API keys generated.
  - `NEXT_PUBLIC_SUPABASE_KEY` in Vercel swapped to `sb_publishable_…`;
    web app verified end-to-end in incognito.
  - Scraper on home laptop swapped to `sb_secret_…` via
    `~/.config/pokefin/env` (`run_scraper.sh` sources it before invoking
    `main.py`). `secretsFile.SUPABASE_KEY` blanked out on the host;
    `secrets_loader.py` now reads exclusively from env.
  - Legacy `anon` and `service_role` JWT-based API keys **revoked** in
    the Supabase dashboard.
- **Pending**: revoke the **HS256 standby JWT signing key** after
  ~30 days. Until then, sessions issued before the asymmetric migration
  remain verifiable. After 30 days every active session will have
  rotated to ECC P-256 and the standby can be safely retired.
- **Review `/privacy` page copy** for legal accuracy and add a contact
  email/handle (currently points at the GitHub repo).
- **Before the catalogue nears 1,000 active products** (328 on 2026-12-27): the
  database API answers with 1,000 rows at most, and the site reads the market
  functions in one call each. From the 1,001st product on, those scraped longest
  ago would be missing on every page, and their own pages would answer 404.
  `fetchSummariesFromRpc()` in `serverMarketData.ts` logs
  `market_summaries_row_limit_reached` when it happens; the other calls
  (`fetchVolumeMetrics`, `clientMarketData.ts`, `compare_prices.py`) say
  nothing. One jsonb result, as `get_daily_exchange_rates()` has it, is better
  than pages, because every page would run the whole function again.
- **CI**: confirm the new GitHub Actions workflow runs on the next PR
  (tsc + lint + jest + npm audit + pip-audit + trufflehog).
