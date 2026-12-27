# Backfills

How to run them, and in which order after an outage: README, "One-time backfills".

## Price Backfill (`backfill_historical_prices.py`)

Fills missing days in `product_price_history` from TCGplayer's price history, up
to one year back (`usd_price`, with `recorded_at` at noon UTC of the day). Days
that already have a price are never changed, and no day after a product's newest
stored price is written: run `./run_scraper.sh` first after an outage.

```bash
python backfill_historical_prices.py --gaps-only         # ask only for what is needed to fill the holes
python backfill_historical_prices.py --products 503,504  # only these product ids
python backfill_historical_prices.py --forward           # first half; --reverse takes the second, in another terminal
python backfill_historical_prices.py --resume checkpoint_<timestamp>.json
```

## Sales-Volume Backfill (`backfill_sales_volume.py`)

One-time backfill of sales-volume history into `product_sales_history`.
For every product it fetches TCGPlayer's infinite-api twice:

- `range=annual` → 52 weekly buckets (Monday-anchored) stored as `granularity='week'` rows (~1 year of coverage)
- `range=month` → 30 daily buckets stored as `granularity='day'` rows (the same rows `main.py` maintains going forward)

Rows are upserted on `(product_id, bucket_date, granularity)`, so re-runs are
idempotent, and buckets older than the product's set release date are dropped.

**Prerequisite**: apply `migrations/0015_product_sales_and_listings_history.sql`
first (paste it into the Supabase SQL editor or apply via the Supabase MCP, per
`audits/HARDENING_FOLLOWUPS.md`). Without it the upserts fail because the
tables don't exist. The script needs the service-role key (same as
`main.py` / `backfill_historical_prices.py`) since RLS blocks anon writes.

```bash
# Standard run (all products):
python backfill_sales_volume.py

# Two-terminal parallel run:
python backfill_sales_volume.py --forward    # first half
python backfill_sales_volume.py --reverse    # second half

# Resume after interruption (each run writes backfill_sales_checkpoint_<timestamp>.json):
python backfill_sales_volume.py --resume backfill_sales_checkpoint_<timestamp>.json

# Debug logging:
python backfill_sales_volume.py --debug
```
