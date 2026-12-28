This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Building without a Supabase project

Five pages (`/`, `/prices`, `/market`, `/stats`, `/analytics`) are prerendered and query Supabase at build time, so a plain `pnpm build` needs real `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_KEY` values. To check that the app builds without them (this is what CI runs):

```bash
pnpm build:stub
```

It starts `scripts/supabase-stub.mjs` (answers every Supabase REST call with an empty result) on a free local port, runs `next build` against it, stops it, and prints which Supabase endpoints the build called. No Supabase project, secrets or `.env.local` are needed, but the build still downloads the Geist fonts from Google Fonts (`next/font/google`), so it needs internet access. The resulting `.next/` has empty pages: never deploy it, and do not expect market data from `next start` after it. The script wipes `.next/cache/fetch-cache` before and after so stub results cannot leak into a later real build. `pnpm build` wipes that folder first as well: Vercel keeps `.next/cache` between builds, and prices from an earlier one would count as fresh for a day.

`SUPABASE_STUB_FIXTURE=catalog pnpm build:stub` serves two made-up products instead of an empty catalog. Use it to check that a prerendered page contains real markup, for example that `.next/server/app/prices.html` has product cards outside its `<script>` tags. Never deploy that build either.

`pnpm test:scripts` runs the stub's own tests (`node --test`; Jest ignores `scripts/`).

## Browser tests for signed-in features

`pnpm test:e2e` builds the app and drives it in Chromium against a throwaway
local Supabase: real Postgres, the real auth server and real PostgREST, with
the schema built from `schema.sql` and `migrations/`. No secrets, Docker or
hosted project are involved.

- Needs Linux x86-64 and Postgres 15+ server binaries (`apt install postgresql`,
  or set `PG_BIN_DIR`), and once: `pnpm exec playwright install chromium`.
- `E2E_SHARD=1/4` runs a quarter of the files, as CI does. `node --test e2e/portfolio.test.mjs` runs one.
- `E2E_VERBOSE=1` prints every service's log. `E2E_CHROMIUM` uses another browser binary.
- A production object that no file in `migrations/` creates goes in
  `e2e/production-only.sql`.

Unit tests mock the Supabase client, so they cannot see a request that runs
without a session. If you change auth, cookies, row level security or a route
under `app/api/`, this is the suite that tells you whether it still works.

## Filters in the URL

A static page that calls `useSearchParams()` loses everything up to the nearest
`<Suspense>` from its HTML. To keep filters in the address bar, use
`app/lib/locationSearch.ts` instead, as `/prices` does: it reads the query after
hydration, writes it without a page download, and follows Back, Forward and
links to the same page.

## Page caching

The public pages are static files that Next.js regenerates in the background
(ISR). All market data goes through `app/lib/serverMarketData.ts`.

- After a run that wrote data, the scraper calls `POST /api/revalidate` with
  `REVALIDATE_SECRET`. The next request for each page then renders it anew,
  prefetches included. Ten seconds later the route does the same again, for
  pages that were being rendered with the old prices when the call came.
- Vercel calls `GET /api/refresh` every five minutes (`crons` in `vercel.json`).
  When the database has a newer reading than at the last call, or a release has
  gone live, it does the same as the scraper's call. So the site also works
  without `REVALIDATE_SECRET`: `/api/revalidate` then refuses every call, and new
  prices show within five minutes instead of at once.
- A time limit covers what both of them miss: a day, or an hour while
  `REVALIDATE_SECRET` is not set.
- A page older than two refresh periods is rendered again before it is served
  (`app/lib/cachePeriod.ts`). Between one and two periods the next visitor still
  gets the old copy, and only a full page load, not a prefetch, renews it.
- When a database read fails, a page keeps its last good data and tries again
  after 5 minutes.
- Add a read by wrapping it in `sharedRead()` and `unstable_cache()`. Give it a
  tag from `app/lib/cacheTags.ts`, let it throw on failure, and never call one
  cached function from inside another: Next.js skips the cache for the inner one.
- The API returns at most 1,000 rows and does not say when it left some out.
  Read history per product, as an embed on `products`, not as one long list.
- Link to a product with `components/IntentLink.tsx`. A plain `<Link>` downloads
  the whole product page as soon as it scrolls into view.
- A link to `/account` or `/portfolio` that a signed-out visitor can see needs
  `prefetch={false}`. The browser remembers the redirect to the login form and
  follows it again after signing in.

- No `loading.tsx` for a page that is cached like this. Next has nothing to
  show until the page arrives, then shows the skeleton anyway, and the content
  sits hidden in the HTML until JavaScript runs. `components/ProductLoadingScreen.tsx`
  shows the product skeleton from the click instead.

## Titles, share cards and search engines

- Give every page its own `title` and `description`. The root layout adds
  " · Pokéfin", the canonical address and the share image. A page that starts
  with `"use client"` gets them from a `layout.tsx` next to it.
- Pages behind sign-in and under `/auth` also need `robots: NO_INDEX`.
- A new public page goes into `app/sitemap.ts` by hand. Products are added by
  themselves.
- `app/lib/site.ts` holds the address the site is served from,
  `https://www.pokefin.ca`. `NEXT_PUBLIC_SITE_URL` is `https://pokefin.ca` and
  only for links in auth emails: Supabase accepts that host, and it redirects.
- To send a visitor to sign in and back, use `loginPathWithNext()` from
  `app/lib/redirects.ts`.

## Dates, times and money

Every date, timestamp and amount a visitor sees goes through
`app/lib/format.ts`. Pages render on the server in UTC and again in the
visitor's browser, so a bare `toLocaleString()` can print two different strings
and break hydration; ESLint rejects it.

Prices are stored in USD. To show one, use `useCurrency().formatPrice(usd)` or,
in a server component, `<Price usd={...} />`. Both follow the visitor's
currency, one remembered choice for the whole site, and always print `C$` or
`US$`. The rules, and what happens without an exchange rate, are in the comment
at the top of `app/context/CurrencyContext.tsx`.

Jest runs in `America/Toronto` unless `TZ` is set. To check another zone:
`TZ=Asia/Tokyo pnpm exec jest app/lib/__tests__/format.test.ts`.

## Errors and logging

Log through `app/lib/logger.ts`, never `console`; ESLint rejects it. The logger
prints only safe fields and, once `NEXT_PUBLIC_SENTRY_DSN` is set, also reports
to Sentry. `app/lib/sentryScrub.ts` decides what a report may contain. The
Sentry SDK collects request bodies by default, passwords included, so every
`Sentry.init` must spread `sentryPrivacyOptions` from that file.

`pnpm run lint` must report 0 errors: CI blocks on it.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deployment

Vercel builds and publishes `master`, and nothing else: `vercel.json` turns the previews of other branches off. A build costs 4 to 8 CPU minutes, also when it is only a preview, and in the last week of 2026 six of seven builds were previews. GitHub builds and tests every pull request anyway (`.github/workflows/ci.yml`), and a failed build on `master` leaves the running version in place.

To see one branch on Vercel, add its name with `true` to `git.deploymentEnabled` on that branch, and take it out again before the merge.
