# 🧾 Pokémon TCG Product Price Tracker

A live price and market-activity dashboard for sealed Pokémon TCG products (Booster Boxes, ETBs, Bundles, and more). Built with Next.js + Supabase, it shows current USD and CAD prices pulled from TCGPlayer, interactive charts for price history, and sales-volume analytics for reading demand and supply.

## 🔧 Features

### Prices
- 💹 **Returns across windows** (7D / 1M / 3M / 6M / 1Y) with color-coded gain/loss
- 📈 **Interactive price charts** (Recharts) with 7D / 1M / 3M / 6M / 1Y toggles
- 📉 **Risk metrics**: CAGR, max drawdown, 30-day volatility
- 🇺🇸→🇨🇦 **Live USD to CAD conversion** (Bank of Canada API)

### Market Pulse
- 📦 **Sales volume history** — units sold, charted as bars under the price
  line. Bars are **per day** on the 7D and 1M ranges and **per week**
  (Monday-start) on 3M / 6M / 1Y, where daily rows are aggregated and the
  backfilled weekly rows fill in earlier history. Transaction counts are
  collected and stored but not currently surfaced in the UI
- 📊 **Volume trend** — trailing 30 days vs the prior 30
- 🏬 **Supply depth** — active listings, total units on market, and days of supply
- 🚦 **Price/volume divergence signals** — *Demand surge*, *Thin supply*, *Distribution*, *Cooling off*
- ➖ **Sales-window metrics** (units sold 7d/30d, volume trend) report `--`
  rather than a number when collection has gone stale, has a hole in it, or
  never happened — so a scraper gap never reads as "zero sold". When TCGplayer
  itself answers that nothing sold in the last 30 days, the scraper records
  that as 0. One deliberate
  exception: a window that simply *starts* before collection began reports the
  partial total, so a newly tracked product shows its lifetime figure instead
  of nothing.
  The **supply metrics** (active listings, units on market, days of supply)
  are guarded the same way: a listings snapshot more than three days old is
  treated as no data rather than presented as current depth

### Browsing
- 🔎 **Advanced filtering**: generation, set code, product type, search
- 🧬 **Variant-aware** (e.g. Koraidon vs Miraidon ETBs)
- 🏪 **Pokémon Center exclusive badges** with special highlighting
- 🖼️ **Product images** with thumbnail derivatives, lazy-loading, and CDN storage
- 👀 **Dual view modes**: grouped by set or flat product listing
- 🔗 **Direct TCGPlayer links** for each item

## 🛠 Tech Stack

- **Frontend**: Next.js (React, TypeScript) + Tailwind CSS + Recharts
- **Backend**: Supabase (PostgreSQL + Storage). Market and catalog data is read straight from PostgREST — there is no custom API layer for it. Auth and account actions do have Next.js route handlers under `frontend/app/api/` (`/api/auth/*`, `/api/account/export`, `/api/account/delete`)
- **Data Scraper**: Python. Prices and sales volume come from TCGPlayer's `infinite-api`; product pictures come from TCGplayer's image server, and Selenium opens a product page only when that has no picture
- **Exchange Rate**: Bank of Canada Valet API (series `FXUSDCAD`)
- **Deployment**: Vercel
- **Image Storage**: Supabase Storage with CDN

## 📦 Product Types Supported

19 product types across ~300 tracked products, including:

- **Booster Boxes**, **Booster Bundles**, and **Booster Packs**
- **Elite Trainer Boxes (ETBs)** — standard retail versions
- **Pokémon Center Exclusive ETBs** — with unique badges
- **Premium / Ultra-Premium / Super-Premium Collections**
- **ex Boxes**, **Special Collections**, **Build & Battle Boxes**, and other sealed products

## 🧪 Local Development

### Prerequisites
- Node.js 22+
- Python 3.15 (pinned in `.python-version`; CI installs and tests on it). 3.11 is the hard floor: Pillow 13, which carries the 2026-10-21 security fixes, dropped 3.10, and `main.py` refuses to start on older versions
- pnpm (see `packageManager` in `frontend/package.json`)
- Supabase account

### Setup
```bash
# Clone repo
git clone https://github.com/0xDario/Pokefin.git
cd Pokefin

# Frontend
cd frontend
pnpm install

# Create environment file
cp .env.example .env.local
# Then fill in .env.local:
#   NEXT_PUBLIC_SUPABASE_URL=your-supabase-url
#   NEXT_PUBLIC_SUPABASE_KEY=your-supabase-publishable-key
#   NEXT_PUBLIC_TURNSTILE_SITE_KEY=your-turnstile-site-key

pnpm dev
```

Browsing prices and charts only needs the two Supabase values. **Login and
signup additionally need Turnstile configured on both sides** — both pages
mount the widget and keep the submit button disabled until it returns a token,
so leaving the placeholder in place makes auth untestable locally.

The site key alone is not sufficient: whichever Supabase project you point at
validates the token server-side, so its CAPTCHA setting must match. Either
disable CAPTCHA protection on your own dev project, or set Cloudflare's
matching always-passing **test secret** under Supabase → Authentication →
Attack Protection and use the paired test site key
(`1x00000000000000000000AA`) here. Pointing a local build at a project
configured with a production secret will reject the test token.

```bash
# Scraper (separate terminal, from the repo root)
python3.15 -m venv venv && source venv/bin/activate
pip install -r requirements.txt
```

The scraper writes to Supabase and therefore needs the **secret** key — the
publishable key the frontend uses is blocked by RLS on writes. Credentials are
read from the environment first, falling back to a gitignored `secretsFile.py`:

```bash
# Preferred: an env file (this is what run_scraper.sh sources)
mkdir -p ~/.config/pokefin && chmod 700 ~/.config/pokefin
cat > ~/.config/pokefin/env <<'EOF'
SUPABASE_URL=your-supabase-url
SUPABASE_SERVICE_ROLE_KEY=your-supabase-secret-key
REVALIDATE_URL=https://www.pokefin.ca/api/revalidate
REVALIDATE_SECRET=the-same-value-as-in-vercel
EOF
chmod 600 ~/.config/pokefin/env   # the shell reads it: see "Quotes" below

# Alternative for local dev only:
cp secretsFileTemplate.py secretsFile.py   # then edit it
```

**Quotes.** The shell reads the env file. A value with a space or a symbol such as
`&`, `$`, `;`, `#` or `<` needs single quotes, `NAME='a value & more'`, or part of
it is lost. (A single quote inside such a value is written `'\''`.) Both wrapper
scripts log an error with the number of a line that the shell cannot take, and
carry on with the others. An unquoted `Name <address>`, a bracket or a lone quote
also costs some or all of the lines below it. The error then says so. Correct the
line soon: with the `REVALIDATE_*` lines below it, the website
is not told about new prices.

After each run that writes something the site shows (a price, picture, exchange
rate, sales or listings), the scraper POSTs to `REVALIDATE_URL` so the site
refreshes its caches at once. Leave both `REVALIDATE_*` lines out to skip it: the
live site also looks for new prices by itself, every five minutes. Use the `www`
address: `pokefin.ca` redirects there, and the hook does not follow redirects.

`secrets_loader` reads `os.environ` and falls back to `secretsFile.py`. It does
**not** read the env file itself — `run_scraper.sh` is what sources it. So if
you went the env-file route, export it yourself before invoking the scraper or
a backfill directly (with `secretsFile.py` this is unnecessary):

```bash
set -a && source ~/.config/pokefin/env && set +a

# One pass and exit
python main.py --run-now

# Or the self-scheduling loop. NOTE: it sleeps to the next 4-hour UTC
# boundary FIRST and only then scrapes, so starting it at 00:05 means
# nothing happens until 04:00. Run --run-now first if you want data now.
python main.py

# In production, cron invokes the wrapper, which sources the env file first
./run_scraper.sh
```

**One run at a time.** `run_scraper.sh` holds a `flock` lock on
`.scraper.lock`. If the previous run is still going, the next one logs
"skipping this run" and exits 0. No run holds the lock for good: each request
has a time limit, and after 3 hours the run is told to stop. It then stores what
it has collected, tells the website, and `run_scraper.sh` exits 124. (macOS has no
`timeout` command; there only the limits of the requests apply.) A run stopped
with Ctrl-C stores and tells the same; a second Ctrl-C while it calls the website
ends it at once.

**Cron.** One line runs it every 4 hours:
`0 */4 * * * /home/you/pokefin/run_scraper.sh >/dev/null`. The script writes its
own `scraper.log`, and prints a line with the reason to stderr when a run fails,
so on a host that can send mail, cron then mails failures only. The weekly backup of
the database has a line of its own, which `./run_backup.sh --setup` adds
([restore/README.md](restore/README.md)).

**Exit code.** `run_scraper.sh` exits 1 when someone should look at
`scraper.log`. The line `update_prices finished with problems` gives the reason:

- TCGplayer refused 10 products in a row, which stops the run (the products it
  did not reach stay due).
- The database did not store 10 products in a row, which stops the run too. A
  short outage passes in the pauses between them, and the run goes on.
- TCGplayer refused, or the database did not store, half or more of the products
  visited, of the listings snapshots or of the sales rows. The site would show
  `--` for them after a few days.
- TCGplayer answered, but half or more of the products that had a recent price
  came back without a price, without sales figures or without listings. Its
  answers have probably changed, and the scraper needs an update. Fewer than 10
  such products say nothing about a run, and products without a recent price are
  normal and do not count. But when a quarter or more of all products stop
  getting a price, they count for as long as that lasts.
- Chrome was needed and could not start.

Two reasons have a line of their own:

- The newest exchange rate is more than 4 business days old
  (`exchange_rate_stale`).
- The website refuses the refresh after the run (`Site revalidation refused`): a
  wrong `REVALIDATE_SECRET`, or a `REVALIDATE_URL` that redirects, does not exist
  or is not https. The prices are stored, and the site finds them by itself within
  five minutes. A refresh that fails for a moment is only a warning.

**Chrome** is only started when TCGplayer's image server does not have a
product's picture. Run the scraper as an unprivileged user: Chrome keeps its
sandbox unless the process is root, or `POKEFIN_CHROME_NO_SANDBOX=1` is set in
the env file for a host whose kernel blocks the sandbox. Chrome never receives
the `SUPABASE_*`, `SMTP_*`, `SHOPIFY_*`, `REVALIDATE_*` or other secret-looking
variables.

#### Updating the scraper host (about five minutes)

Do this between two runs (runs start at 00, 04, 08, 12, 16 and 20 UTC).

```bash
cd ~/pokefin                       # wherever the repository is checked out
git pull                           # same command, same env file, nothing to configure
source venv/bin/activate && pip install -r requirements.txt && deactivate
./run_scraper.sh; echo "exit code $?"
```

A good run logs "Acquired run lock" near the top and "Prices held for
confirmation" near the end, and exits with code 0. Until migration
`0030_price_plausibility_guard.sql` is applied, each run also logs
"product_price_pending does not exist"; prices are still collected, but a
price that jumps 3x or more is written without waiting for a second look. The
order does not matter: apply 0030 before or after the update.

If anything goes wrong, `git checkout <previous commit>` brings the old scraper
back; it works with 0030 applied.

### When you add a set or a product

Add the row in Supabase: the set in `sets`, the product in `products` with its set,
type and TCGplayer address. Two products of the same set and type need different
variants; the database refuses the second one otherwise. Then, with the environment
of the scraper (`set -a && source ~/.config/pokefin/env && set +a`):

```bash
python generate_skus.py                                   # a dry run: shows the new SKUs
python generate_skus.py --apply                           # stores them
python backfill_historical_prices.py --products 503,504   # the ids of the new products
python backfill_sales_volume.py --products 503,504
./run_scraper.sh                                          # today's prices and the pictures
```

Until `generate_skus.py --apply` has run, a new product is missing from the SKU list
in Seller Tools, and the page says how many are.

Do the same after you correct the variant of a product. Its SKU changes with it, and
the script prints the old and the new one: change it in your shop too. The script does
not remember old SKUs, so a later product of the same set and type may get the old one,
and your listing would then be compared with that product.

### When a new era starts

The first set of a new era ("Scarlet & Violet" was one) needs more than its row
in `sets`. Its sets get a number in `sets.era_number`: two to four capital
letters and the number, such as `SV1`. Until those letters are in these lists,
a search for "SV 1" finds nothing, and listings and imported rows that name the
number have to be checked by hand:

1. `ERA_PREFIXES` in `frontend/app/lib/eraNumber.ts`: the letters.
2. `ERA_PREFIXES` and `ERA_NAME` in `update_shopify_skus.py`: the same letters,
   and the name of the era. `pytest tests/test_shopify_tools.py` fails while the
   two lists of letters differ.
3. `GENERATION_CODES` in `generate_skus.py`: the letters its SKUs start with.
   Without an entry they are the first letters of the name's words, "&" included.

### One-time backfills

Same environment requirement as above — `set -a && source ~/.config/pokefin/env && set +a` first.

```bash
python backfill_historical_prices.py --gaps-only   # fill holes in price history
python backfill_historical_prices.py --products 503,504   # only these product ids (newly added products)
python backfill_sales_volume.py                    # seed a year of volume history
python backfill_thumbnails.py                      # generate image thumbnails
```

**After the scraper was off for a day or more**, run `./run_scraper.sh` first and
the price backfill after it. The site shows a product's price only while its
newest history row agrees with it, so the backfill never writes a day after the
newest stored price. It says how many days it left out for that reason; the same
command fills them once the scraper has stored the current prices.

Each one ends with "complete" and exit code 0 only when every product is done.
Otherwise it names the products that failed, prints the command that continues
the run, and exits 1. The price and sales backfills stop after 5 failed products
in a row: TCGplayer is then blocking or down, or its answers have changed.

### Correcting a product's TCGplayer address

When a product was added with the address of another one, its picture and its
whole history belong to that other product. Changing only `url` would show the
change as a price crash. In the Supabase SQL editor, with the right id and
address:

```sql
begin;
update products
   set url = 'https://www.tcgplayer.com/product/123456/the-right-product',
       usd_price = null, image_url = null, last_image_update = null
 where id = 503;
delete from product_price_history where product_id = 503;
delete from product_sales_history where product_id = 503;
delete from product_listings_history where product_id = 503;
delete from product_price_pending where product_id = 503;
commit;
```

Then fill in the history of the right product (same environment as above):

```bash
python backfill_historical_prices.py --products 503
python backfill_sales_volume.py --products 503
```

The site shows `--` for the product until the next scraper run stores its current
price and picture. `./run_scraper.sh` does that at once.

### Comparing Shopify prices

```bash
python compare_prices.py --shopify products_export.csv --export comparison.csv
python compare_prices.py --shopify-source api --export comparison.csv
```

The first line reads a product export (Shopify, Products, Export), the second
asks the shop itself. That needs `SHOPIFY_STORE_DOMAIN` and
`SHOPIFY_ADMIN_API_TOKEN` in the environment, for an app with the scope
`read_products`. Without the permission "View product costs", costs and profits
are `N/A`, and the script says so. A file without a SKU or price column ends with
a message and exit code 1.

The report and the CSV give the exchange rate and its date. Without a rate from
the database the script stops with exit code 1 and compares nothing. The CSV has
one row for every listing in the report: `NO MARKET PRICE` marks a product
without a current price, `NO MATCH` a SKU that Pokéfin does not know.

Prices are compared by SKU alone. A listing whose title does not fit the product its
SKU stands for is named at the top of the report and in the column `SKU Check`. Look
at those before you change a price.

### 📰 The Pokéfin Weekly

`generate_weekly_report.py` renders a newspaper-style PDF of the week's market
action — returns by product category across 7D/1M/6M/1Y, best and worst movers,
and a derived narrative headline. It reads Supabase and writes to `reports/`;
it never writes to the database.

```bash
python generate_weekly_report.py   # writes reports/pokefin_weekly_<date>.{html,pdf}
```

The full-table fetch is retried: `product_price_history` is ~141k rows at 1000
a request, so a run is ~142 sequential calls and a single reset used to cost
the whole edition — the 2026-08-14 report was lost exactly that way. Transient
transport faults, 429, 5xx and PostgREST's own connection-group errors are
retried with exponential backoff; a 4xx is not, since a bad request fails
identically five times. If every attempt is exhausted the exception
propagates rather than returning a partial history,
because half a history makes a wrong newspaper rather than an obviously
missing one.

Deciding *which* failures those are takes more care than it looks like it
should. `postgrest-py` raises `APIError` for every non-2xx and discards the
HTTP status, so its `code` is one of two unrelated things depending on the
response body: the HTTP status as an int when the body is not JSON, or a
PostgreSQL `SQLSTATE` / PostgREST identifier when it is — and PostgREST
*does* return JSON for a 500. Reading one as the other silently classifies
every server-side failure as permanent.

A PostgREST identifier carries no status at all once `APIError` has dropped
it, so the transient ones are named explicitly: group 0 is connectivity
(`PGRST000`–`PGRST003`) and `PGRSTX00` is a fault in its database driver;
every other group is a request, schema-cache or JWT problem that will fail the
same way five times. `PGRST003` matters most in practice — a pool-acquisition
timeout, returned as **504**, which the client library's own retry does not
cover because it only retries 503 and 520 on GET. 500, 502 and 504 all arrive
here unretried.

Three things it needs:

- **Current prices.** When a quarter or more of the active products have no price
  from the last 3 days, the generator says so, writes nothing and exits 1.
- **Chrome or Chromium on PATH.** The PDF is produced by `--headless
  --print-to-pdf`; without a browser the generator exits non-zero rather than
  leaving last week's file in place. A Chrome that does not finish within 180
  seconds is stopped and reported the same way.
- **Enough price history to be meaningful.** Products with fewer than 3
  distinct prices in the trailing year are treated as illiquid and excluded
  from every ranking, so a product whose price never moved cannot manufacture
  a headline. The run prints how many it dropped.

`run_weekly_report.sh` is the scheduler wrapper: it sources the credentials
file, runs the generator, verifies *this* run produced a PDF, emails it if
email is configured, and posts a desktop notification. It derives the repo
location from its own path, so the same script works from a macOS checkout and
from the Linux scraper host. On macOS it is scheduled by
`~/Library/LaunchAgents/com.pokefin.weekly.plist` (Fridays 17:00); on Linux,
add it to cron.

#### Emailing the edition

`send_weekly_email.py` attaches the PDF and puts the front page's marquee
figures in the body. Those figures come from `pokefin_weekly_<date>.summary.json`,
which the generator writes alongside the PDF — the email cannot drift away from
the edition it is attached to, and no HTML is scraped to build it.

It is **opt-in and non-fatal**. With nothing configured it prints a line and
exits 2; the wrapper treats that as normal, because the PDF on disk is the
deliverable and email is only delivery. A genuine send failure, or settings of
which some are missing (exit 1), is logged, printed to stderr and flips the
notification, but the run still counts as a success.

Configuration is plain SMTP, so the provider is config rather than code. Add to
`~/.config/pokefin/env` (the same file the scraper's credentials live in — it is
gitignored, and nothing is ever read from the repo):

```sh
REPORT_EMAIL_TO='you@example.com, friend@example.com'  # one address, or several with commas
REPORT_EMAIL_FROM='Pokefin Weekly <weekly@yourdomain.com>'  # must be verified with the provider
SMTP_HOST='smtp-relay.brevo.com'         # Brevo
SMTP_PORT='587'                          # 465 switches to implicit TLS
SMTP_USER='...'                          # Brevo: the SMTP login, not your email
SMTP_PASS='...'                          # the SMTP key
```

Keep the single quotes: without them a space or a symbol cuts the value off.

For Resend, which also sends the site's own emails since 2026-12-28:

```sh
REPORT_EMAIL_FROM='Pokefin Weekly <noreply@pokefin.ca>'
SMTP_HOST='smtp.resend.com'
SMTP_PORT='465'
SMTP_USER='resend'                       # this word, for everybody
SMTP_PASS='...'                          # an API key with "Sending access"
```

For Amazon SES instead, only the first three change:

```sh
SMTP_HOST='email-smtp.us-east-1.amazonaws.com'   # your region
SMTP_USER='...'                                  # SMTP username from IAM
SMTP_PASS='...'                                  # SMTP password from IAM
```

Two provider gotchas worth knowing before the first Friday: the **From address
must be verified** with whichever provider you use, and a **new SES account is
sandboxed** — it can only send to verified recipients until you request
production access. Both failures surface in `reports/weekly_report.log` with
the provider's own rejection text.

To test without waiting for Friday:

```sh
./venv/bin/python send_weekly_email.py reports/pokefin_weekly_latest.pdf \
  reports/pokefin_weekly_<date>.summary.json
```

## 📊 How It Works

1. **Cron runs the Python scraper** on the host (via `run_scraper.sh`). Each
   product is visited once per UTC day, the day its price counts for: it is due
   when its last price is from before 00:00 UTC today. The first run of a day
   visits everything, and the later ones only what is left: products that TCGplayer
   refused or has no price for, and price jumps that wait for confirmation.
2. **Prices and sales volume** come from TCGPlayer's `infinite-api`. In the
   normal case that is one request per product — `range=month` returns the
   latest market price *and* 30 days of daily buckets together. When `month`
   answers without a price, the scraper asks `quarter`, `semi-annual` and
   `annual`; those yield a price but **no** daily volume buckets, since only
   `month` is daily. When a request is *refused*, it stops there and the next
   run asks again: a weekly figure is not today's price.
   Three rules decide what is recorded:
   - A price whose newest bucket is more than 14 days old is not recorded, so
     the site shows `--` and the date of the last real price.
   - A product whose URL pins a language (`?Language=Japanese`) only takes the
     price and sales of that language.
   - A price that is not a finite positive number, or is $500,000 or more, is
     dropped. A price that moved 3x or more against the stored one is held in
     `product_price_pending` and written only when the next run sees it again
     (within 10%). If that table can't be read for a moment, the move waits
     for another run.
   Each price's history row is written before its product row, so an
   interrupted run never leaves a product marked updated without its history.
3. **Listing depth** is snapshotted per product per day from TCGPlayer's
   marketplace search API (active listings, units available, lowest ask).
4. **Product pictures** come from TCGplayer's image server by product id and are
   uploaded to Supabase Storage alongside a small WebP thumbnail used by list
   views. A stored picture is checked every 30 days, during a price visit, and
   uploaded only when it changed. If the image server has none, Selenium opens
   the product page; a picture is only taken when its address names this
   product's id, never one from the "similar products" row.
5. **History tables** (`product_price_history`, `product_sales_history`,
   `product_listings_history`) feed trend analysis, charts, and the
   `get_market_product_volume_metrics()` RPC behind Market Pulse.
6. **Bank of Canada Valet API** (series `FXUSDCAD`) provides the daily USD→CAD
   rate; the scraper stores one row per Bank of Canada date, also for days it
   missed, and logs `exchange_rate_stale` when the newest is more than 4 business
   days old.
7. **Next.js frontend** renders it, with server-side caching on the list pages
   and per-product data fetched from PostgREST.

## 🗄 Database

**Lost the database, or moving to a new Supabase project?** Follow
[restore/README.md](restore/README.md). The backup that you need for it is made every
week by `run_backup.sh`, on the computer that runs the scraper. The guide's first part
says how to set that up, so read it before the bad day.

Schema reference lives in `schema.sql` (context only — not meant to be run).

Migrations are hand-written SQL in `migrations/`, applied via the Supabase SQL
editor or MCP, and tracked in `audits/HARDENING_FOLLOWUPS.md`.

They are applied **incrementally to the live project**. This directory is not a
from-scratch bootstrap and cannot rebuild the database on its own (a backup and
`restore/` can):

- Nothing here creates the core tables (`products`, `sets`, `product_types`,
  `generations`, `product_price_history`) — they predate the directory and are
  described in `schema.sql`.
- Two functions the migrations operate on are not defined anywhere in the repo:
  `0006` revokes privileges on `handle_new_profile_portfolio()` and `0007`
  alters `get_price_history_deduplicated(bigint[], text)`. Both exist only in
  the live database.
- Production is believed to carry a legacy `portfolio_holdings (portfolio_id)`
  index created outside these files (`0014` dropped the repo's
  `portfolio_holdings_portfolio_id_idx` as its duplicate). `0025` therefore
  creates `portfolio_holdings_portfolio_id_idx` and
  `portfolio_lots_holding_id_idx` only where no equivalent btree index
  exists, so on production it may create one, both, or neither.
- Not every file is re-runnable: `0003_integrity_constraints.sql` uses bare
  `ALTER TABLE ... ADD CONSTRAINT` and errors on a second run. The rest,
  including `create_box_recipes.sql`, is idempotent.

#### Verify that a migration actually applied

**Do this after every apply.** On 2026-08-13 a migration was applied twice
through the Supabase SQL editor and reported success both times while the
database kept running an earlier revision of the same file — the editor said
OK, the ledger gained rows, and the functions were present and working, just
not the versions in the repo. It was caught only by reading
`pg_get_functiondef` by hand.

```bash
python verify_migration.py migrations/0023_price_freshness_guard.sql
```

That prints one SQL statement. Run it (SQL editor, psql, or an agent's
`execute_sql`) and every row must say `OK`; `MISMATCH` means the deployed
object differs from the file and names the facet, `MISSING` means it is not
there at all. Pass several files — `migrations/*.sql` works — and each row is
labelled with the file it came from. Needs no database credentials of its own.

What it checks, and why each is there rather than just the body:

| | |
|---|---|
| **functions** | Body, `SECURITY DEFINER`, the `SET search_path` pin, volatility, strictness, parallel safety, and the argument signature. A `DROP`+`CREATE` discards the first two, and a trigger that became `SECURITY INVOKER` has an identical body and no privileges. The signature is compared against `pg_get_function_identity_arguments`, not by argument count — count alone cannot tell `f(text)` from `f(integer)`. Quoted identifiers in the body are compared verbatim, since the hash lowercases everything and `"UserID"` ≠ `"userid"`. |
| **indexes** | Definition, not name. `CREATE INDEX IF NOT EXISTS` is a *no-op* against an index already holding the name with different columns, so a name-only check certifies exactly the drift worth catching. Columns, ordering, method, uniqueness, partial predicate, and validity — an index left `INVALID` by an interrupted `CONCURRENTLY` build exists, is named correctly, and is ignored by the planner. |
| **privileges** | `GRANT`/`REVOKE` on functions and tables, as *effective* access. Revoking from `anon` while `PUBLIC` still holds the privilege changes nothing, and that reads as `MISMATCH` here. |
| **config** | Standalone `ALTER FUNCTION ... SET`, so a `search_path` hardening migration that touches no function body is still verifiable. |
| **roles** | `ALTER ROLE ... SET`, against `pg_roles.rolconfig` — the statement-timeout guards in `0009`. |
| **RLS** | `ALTER TABLE ... ENABLE/DISABLE ROW LEVEL SECURITY`. |

Bodies are compared by hashing the file's text and having Postgres hash its own
`pg_proc.prosrc` the same way — both stripped of `--` comments, whitespace
collapsed, spaces beside parens and commas removed, lowercased. The comment
stripping respects single-quoted literals and double-quoted identifiers, so a
body containing `'prefix--one'` or `"a--b"` is not truncated at the marker and
cannot hash the same as one containing `'prefix--two'` or `"a--c"`.

**Every statement is accounted for**, which matters more than any single
check. The failure to guard against is a partial verification that reads as a
full one: `0009` is three `statement_timeout` guards and three `search_path`
pins, and an earlier revision checked only the pins — every printed row said
`OK` while the half the migration is named after had never been looked at.

So each top-level statement now lands in exactly one of three places. It is
verified; or it is a kind deliberately out of scope — `CREATE POLICY`, `ALTER DEFAULT
PRIVILEGES`, constraints, triggers, column definitions, data — which is
**counted and printed** under `NOT VERIFIED`; or the parser could not read it, and it is
refused by name. The exit code says which:

| | |
|---|---|
| `0` | everything in the file was verified |
| `1` | something was refused — the parser could not read it (this outranks `2`) |
| `2` | nothing here is verifiable (`0008`, policies only); no query is printed |
| `3` | verified what it could; the rest is listed under `NOT VERIFIED` |

An `ALTER` and a `CREATE` assert different things, so they are compared
differently. `ALTER FUNCTION … SET` and `ALTER ROLE … SET` name one setting and
leave the rest of the catalogue entry alone, so each is checked for *presence*
— pinning `search_path` on a function that already carries a `statement_timeout`
is not drift. A `CREATE OR REPLACE` assigns every property specified or implied
and drops the ones it omits, so its config is compared *whole*: a leftover pin
the file no longer asks for is worth knowing about, on a `SECURITY DEFINER`
function especially.

Unquoted identifiers are folded to lower case, since the server folds them too
and `CREATE FUNCTION RebuildCache()` would otherwise report `MISSING`.

Index definitions keep their literals — layout is stripped only outside them,
and since `lower()` cannot be applied selectively in SQL the literals are also
compared verbatim. Otherwise `WHERE status = 'ACTIVE'` and `'active'` normalise
together, as do `'in progress'` and `'inprogress'`, and a wrong index reports
`OK`.

Return types are not compared. Argument names and types are, in the dialect
`pg_get_function_identity_arguments` speaks — which is why the file's spellings
are mapped (`INT` → `integer`, `VARCHAR` → `character varying`). A signature it
could not translate is reported as a difference naming both sides, rather than
being handed to `to_regprocedure`, which *raises* on a type it cannot parse and
would take every other check in the query down with it.

Argument modes are honoured — an `OUT` parameter is excluded from both the
count and the signature — and two overloads sharing a name and arity stay
distinct expectations, since `f(text)` is not `f(integer)`.

Quoted identifiers keep their case wherever they appear, because `"UserID"` and
`"userid"` are different columns and every comparison here lowercases. In a
body and an index definition they are compared verbatim; in a *setting* value
the whole setting is refused instead — a quoted schema in a `search_path` pin
is precisely what must not be certified by a blind comparison.

Index parentheses are dropped so Postgres's own re-parenthesising doesn't read
as drift, which means grouping is not compared. Whitespace *between words* is
kept as a single space — deleting it flattened `deleted_at IS NULL` onto
`deleted_atisnull`, which is also what an index on a boolean column of that
name flattens to. A partial index whose predicate compares against a literal is
refused: Postgres renders it back with a resolved cast (`'active'::text`) the
file doesn't carry, and stripping the cast on both sides would hide a genuine
difference of type. With one operator that costs
nothing; with two, `((a+b)*c)` and `(a+(b*c))` flatten together — so an
expression or predicate carrying more than one is **refused** rather than
certified. Operators are detected as runs of operator characters, not from a
list: a list omitted the bitwise ones, and Postgres lets anyone define new
operators, so no list could be complete. Any clause beyond the predicate — `INCLUDE`
columns, a `WITH` storage clause, a `TABLESPACE` — plus dollar-quoted constants
and **function calls** are refused for the same reason — the
expectation would describe a different index, or one Postgres could never
render back to match. `lower(a)` strips to `lowera`, which is exactly what an
ordinary index on a column of that name strips to.

Within one file the last word wins, because that is all the catalogue keeps: a
function replaced twice, or a privilege granted and then revoked, leaves one
expectation rather than two that cannot both hold. `CREATE INDEX IF NOT EXISTS`
inverts it — the *first* definition lands and the second is a no-op — for the
same reason: it is what the catalogue ends up holding. Source order decides it — an
`ALTER FUNCTION … SET` *before* a `CREATE OR REPLACE` of the same signature
asserts nothing, since the create drops what it set. Across files it does not —
an earlier migration superseded by a later one is *expected* to report
`MISMATCH`. Function bodies remain blind to a change confined to a literal's
case or internal spacing.

Anything it cannot read faithfully is **refused by name**, printed, and the
exit code is non-zero — nothing is silently skipped, because a skip in a
verifier reads the same as a pass. That covers a nested dollar-quoted literal
or a block comment inside a body (the two normalisations could not be
guaranteed to agree on them), an `E'...'` escape-string body (comparing it
honestly would need a real decoder), a column-level grant such as
`GRANT SELECT (email) ON ...`, a grantee resolved at apply time such as
`CURRENT_USER`, and a `GRANT`/`REVOKE` the parser could not read at all —
`ON ALL TABLES IN SCHEMA`, say. A single-quoted body *is*
supported: its doubled quotes are syntax rather than content, so they are
unescaped before hashing, and `AS 'SELECT ''x'''` produces the same
expectation as `AS $$SELECT 'x'$$` — as it must, since Postgres stores the
same `prosrc` for both.

Expectations come from the file you pass, so when a *later* migration
redefines an object, verify against that later file. `0002` reports a body
`MISMATCH` for `delete_my_account` because `0010` redefines it, and
`20260506`'s two dropped indexes report `MISSING` because `0014` drops them —
both correct.
Likewise `0011` reports a volatility `MISMATCH` for `export_my_data` once
`0024` is applied (and `0024` a body `MISMATCH` after `0053`), and `0025` prints no query at all because its indexes are
created inside a `DO` block; check it with the query in that file's header.
After `0027`, `0022` also reports a body `MISMATCH` for
`get_market_product_volume_metrics`. After `0028`, `20260506` reports one for
`get_market_product_metrics`, `0026_sets_era_number` one for
`get_market_product_summaries` and `0023` one for `get_set_analytics`. All
correct. (`20260506` already mismatches in production before `0028`: see
`audits/remediation/sql/WP10-live-metrics-20260508.sql`.) `0037` in turn
re-defines `0027`'s function, `0054` re-defines `get_market_product_returns` and
`get_market_product_metrics` from `0028`, and `0055` its `get_set_analytics`.

The editor's own trap is worth knowing: it runs **the selected text** when
there is a selection, so a stray click before Run silently applies a fragment.
Select all first, or prefer MCP `apply_migration`.

**A migration that adds a trigger to `auth.users`, or takes a right away from `anon`
or `authenticated`,** needs the same line in `restore/after_restore.sql`, because a
dump leaves both out. `frontend/e2e/restore.test.mjs` fails when it is missing.

The ordering constraints that matter when applying a *new* migration, or
replaying a subset:

- `create_box_recipes.sql` must precede `0002`, which does
  `ALTER TABLE public.box_recipes`.
- `20260506_market_performance_functions.sql` must precede `0007`, which pins
  `search_path` on the three functions it creates (`0009` also consumes them).
- `20260506_market_performance_functions.sql` must also precede `0022` and
  `0023`, which re-define two of those same three functions to add their
  freshness guards. **It sorts last by filename**, so "apply everything in
  filename order" is wrong and actively harmful: replaying it after `0023`
  restores the unguarded `get_set_analytics` silently (same signature, so
  `CREATE OR REPLACE` succeeds) and hard-errors on `get_market_product_summaries`
  (`0023` widens its return type, which `CREATE OR REPLACE` cannot do). Treat
  it as the earliest file, not the latest. It must also precede `0028`, which
  re-defines `get_market_product_metrics` with bounded reads; replaying
  `20260506` after `0028` silently restores the unbounded body.
- `0023` and `0026_sets_era_number` must precede `0028`, which re-defines
  `get_set_analytics` and `get_market_product_summaries` (same shape as
  `0026`). Replaying either after `0028` silently restores the slow body.
- `0027` must precede `0037`, and `0028` must precede `0054` and `0055`:
  replaying an older one silently restores its rules.
- Otherwise apply numbered files in numeric order.

All history tables are readable by `anon`/`authenticated` under RLS and written
only by the scraper's secret key.

## 🤝 Contributing

Contributions welcome! Areas for improvement:
- Additional retailers (CardMarket, eBay, etc.)
- Mobile app development
- New product types or filtering options
- Performance optimizations
- API endpoint creation

## ⚠️ Disclaimer

This tool is for informational purposes only. Prices are sourced from TCGPlayer.com and may not reflect real-time market conditions. Always verify prices on official retailer websites before making purchases.

---

**Built for the Pokemon TCG community** 🃏
