#!/usr/bin/env python3
"""
Enhanced script to backfill historical price data from TCGPlayer's infinite-api
Automatically fetches 365 days (max) of price history with intelligent rate limiting

Features:
- Multi-range API fetching (1M, 3M, 6M, 1Y) for maximum data coverage
- Intelligent rate limiting with exponential backoff
- Session recycling to avoid bot detection
- Checkpoint/resume functionality
- Robust error handling and retries
- Detailed progress tracking

A backfill fills only days BEFORE a product's newest stored price. After an
outage run ./run_scraper.sh first, then this script.

Usage:
  # Standard run (all products, 365 days automatically):
  python backfill_historical_prices.py

  # Run forward direction (first half of products):
  python backfill_historical_prices.py --forward

  # Run reverse direction (second half of products):
  python backfill_historical_prices.py --reverse

  # Run both in parallel (two terminals for faster processing):
  Terminal 1: python backfill_historical_prices.py --forward
  Terminal 2: python backfill_historical_prices.py --reverse

  # Only specific products (DB ids), e.g. ones just added:
  python backfill_historical_prices.py --products 503,504,505

  # Resume from checkpoint after interruption:
  python backfill_historical_prices.py --resume checkpoint_20250109_143022.json
"""
import argparse
import logging
import time
import random
import json
import re
import sys
from datetime import datetime, timedelta, timezone
from urllib.parse import urlparse, parse_qs
import requests
from database import connect, is_passing_failure
from secrets_loader import load_supabase_credentials
from tcgplayer_api import is_usual_answer, select_api_result

SUPABASE_URL, SUPABASE_KEY = load_supabase_credentials()
import os

# === Logging Setup ===
logging.basicConfig(
    level=logging.INFO,
    format='%(asctime)s - %(levelname)s - %(message)s',
    datefmt='%Y-%m-%d %H:%M:%S'
)
logger = logging.getLogger(__name__)

# === Supabase Setup ===
supabase = connect(SUPABASE_URL, SUPABASE_KEY)

# === Rate Limiting Configuration ===
RATE_LIMIT_CONFIG = {
    'min_delay': 2.0,        # Minimum delay between requests (seconds)
    'max_delay': 5.0,        # Maximum delay between requests (seconds)
    'session_recycle_after': 100,  # Recycle API session after N products
    'max_retries': 3,        # Maximum retry attempts per product
    'retry_backoff_base': 2, # Base for exponential backoff (seconds)
    'max_backoff': 60,       # Ceiling for the error backoff (seconds)
    'max_consecutive_failures': 5,  # Stop the run after N products in a row failed
    'timeout': 20,           # Page load timeout (seconds)
}

# Browser fingerprint profiles — one is chosen at random per script run
# and stays consistent throughout (a real browser doesn't change UA mid-session).
BROWSER_PROFILES = [
    {
        "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        "Sec-Ch-Ua": '"Google Chrome";v="131", "Chromium";v="131", "Not_A Brand";v="24"',
        "Sec-Ch-Ua-Mobile": "?0",
        "Sec-Ch-Ua-Platform": '"macOS"',
        "Accept-Language": "en-US,en;q=0.9",
    },
    {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        "Sec-Ch-Ua": '"Google Chrome";v="131", "Chromium";v="131", "Not_A Brand";v="24"',
        "Sec-Ch-Ua-Mobile": "?0",
        "Sec-Ch-Ua-Platform": '"Windows"',
        "Accept-Language": "en-US,en;q=0.9",
    },
    {
        "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
        "Sec-Ch-Ua": '"Google Chrome";v="130", "Chromium";v="130", "Not_A Brand";v="24"',
        "Sec-Ch-Ua-Mobile": "?0",
        "Sec-Ch-Ua-Platform": '"macOS"',
        "Accept-Language": "en-US,en;q=0.9",
    },
    {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
        "Sec-Ch-Ua": '"Google Chrome";v="130", "Chromium";v="130", "Not_A Brand";v="24"',
        "Sec-Ch-Ua-Mobile": "?0",
        "Sec-Ch-Ua-Platform": '"Windows"',
        "Accept-Language": "en-US,en;q=0.9",
    },
    {
        "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:133.0) Gecko/20100101 Firefox/133.0",
        "Sec-Ch-Ua": None,  # Firefox doesn't send Sec-Ch-Ua
        "Sec-Ch-Ua-Mobile": None,
        "Sec-Ch-Ua-Platform": None,
        "Accept-Language": "en-US,en;q=0.5",
    },
    {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0",
        "Sec-Ch-Ua": None,
        "Sec-Ch-Ua-Mobile": None,
        "Sec-Ch-Ua-Platform": None,
        "Accept-Language": "en-US,en;q=0.5",
    },
]

# Select one profile for the entire script run
ACTIVE_PROFILE = random.choice(BROWSER_PROFILES)


def _create_session():
    """Create a requests.Session pre-configured with the active browser profile."""
    session = requests.Session()
    # Set persistent headers on the session so every request uses the same fingerprint
    session.headers.update({
        "User-Agent": ACTIVE_PROFILE["User-Agent"],
        "Accept": "application/json, text/plain, */*",
        "Accept-Encoding": "gzip, deflate, br",
        "Accept-Language": ACTIVE_PROFILE["Accept-Language"],
        "Origin": "https://www.tcgplayer.com",
        "Sec-Fetch-Dest": "empty",
        "Sec-Fetch-Mode": "cors",
        "Sec-Fetch-Site": "same-site",
        "Connection": "keep-alive",
        "DNT": "1",
    })
    # Add Sec-Ch-Ua headers only for Chrome profiles (Firefox doesn't send them)
    for key in ("Sec-Ch-Ua", "Sec-Ch-Ua-Mobile", "Sec-Ch-Ua-Platform"):
        if ACTIVE_PROFILE.get(key):
            session.headers[key] = ACTIVE_PROFILE[key]
    return session

# API ranges for the infinite-api endpoint (shortest -> longest)
# We try multiple keys per range to handle naming variations.
# Ordered FINEST FIRST: the merge in extract_historical_prices_api is
# first-wins, so real daily prices from `month` must land before the weekly
# `annual` buckets, which only flat-fill one price across seven days.
# covers_days is how far back each range reaches, used by ranges_covering()
# to skip requests that cannot contain a date we still need.
API_RANGE_CONFIG = [
    {"label": "1M", "keys": ["month", "monthly", "1m"], "covers_days": 30},
    {"label": "3M", "keys": ["quarter", "3m"], "covers_days": 90},
    {"label": "6M", "keys": ["semi-annual", "semiannual", "6m"], "covers_days": 182},
    {"label": "1Y", "keys": ["annual", "year", "1y"], "covers_days": 365},
]

# === Checkpoint Management ===
class CheckpointManager:
    """Manages checkpoints for resuming interrupted backfill runs"""

    def __init__(self, checkpoint_file=None):
        self.checkpoint_file = checkpoint_file or f"checkpoint_{datetime.now().strftime('%Y%m%d_%H%M%S')}.json"
        self.data = self._load()

    def _load(self):
        """Load existing checkpoint or create new one"""
        if os.path.exists(self.checkpoint_file):
            try:
                with open(self.checkpoint_file, 'r') as f:
                    logger.info(f"Loaded checkpoint from {self.checkpoint_file}")
                    return json.load(f)
            except Exception as e:
                logger.warning(f"Could not load checkpoint: {e}")

        return {
            'processed_products': [],
            'failed_products': [],
            'stats': {
                'total_inserted': 0,
                'total_failed': 0,
                'total_skipped': 0,
            },
            'last_updated': None,
        }

    def save(self):
        """Save checkpoint to disk"""
        try:
            self.data['last_updated'] = datetime.now().isoformat()
            with open(self.checkpoint_file, 'w') as f:
                json.dump(self.data, f, indent=2)
            logger.debug(f"Checkpoint saved to {self.checkpoint_file}")
        except Exception as e:
            logger.error(f"Failed to save checkpoint: {e}")

    def mark_processed(self, product_id):
        """Mark a product as successfully processed"""
        if product_id not in self.data['processed_products']:
            self.data['processed_products'].append(product_id)
            # A retry that worked is no longer a failure.
            if product_id in self.data['failed_products']:
                self.data['failed_products'].remove(product_id)
            self.save()

    def mark_failed(self, product_id):
        """Mark a product as failed"""
        if product_id not in self.data['failed_products']:
            self.data['failed_products'].append(product_id)
            self.save()

    def is_processed(self, product_id):
        """Check if product was already processed"""
        return product_id in self.data['processed_products']

    def update_stats(self, inserted=0, failed=0, skipped=0):
        """Update statistics"""
        self.data['stats']['total_inserted'] += inserted
        self.data['stats']['total_failed'] += failed
        self.data['stats']['total_skipped'] += skipped
        self.save()

# === Rate Limiter ===
class RateLimiter:
    """Intelligent rate limiter with exponential backoff"""

    def __init__(self, config=RATE_LIMIT_CONFIG):
        self.config = config
        self.last_request_time = 0
        self.consecutive_errors = 0

    def wait(self):
        """Wait appropriate amount of time before next request"""
        elapsed = time.time() - self.last_request_time

        # Calculate base delay with jitter
        base_delay = random.uniform(self.config['min_delay'], self.config['max_delay'])

        # Add exponential backoff if there were recent errors
        if self.consecutive_errors > 0:
            backoff = self.backoff_seconds()
            delay = base_delay + backoff
            logger.debug(f"Rate limiting with backoff: {delay:.2f}s (errors: {self.consecutive_errors})")
        else:
            delay = base_delay

        # Wait if needed
        if elapsed < delay:
            sleep_time = delay - elapsed
            time.sleep(sleep_time)

        self.last_request_time = time.time()

    def backoff_seconds(self):
        """Extra delay owed to recent errors, capped at max_backoff.

        Uncapped, base ** consecutive_errors doubles on every failed attempt
        and reached 8+ minutes per request after four failed products.
        """
        if self.consecutive_errors <= 0:
            return 0
        return min(
            self.config['retry_backoff_base'] ** self.consecutive_errors,
            self.config['max_backoff'],
        )

    def record_error(self):
        """Record an error for backoff calculation"""
        self.consecutive_errors += 1

    def reset_errors(self):
        """Reset error count after successful request"""
        self.consecutive_errors = 0

def extract_tcgplayer_product_id(url):
    """Extract the TCGPlayer product ID from the product URL."""
    if not url:
        return None
    match = re.search(r"/product/(\d+)", url)
    if match:
        return match.group(1)
    return None


def extract_preferred_language(url):
    """Extract preferred language from the URL query string (if present)."""
    try:
        query = parse_qs(urlparse(url).query)
        lang = query.get("Language") or query.get("language")
        if lang:
            return lang[0]
    except Exception as e:
        logger.debug(f"Could not parse language from URL: {e}")
    return None


def _api_headers(referer=None):
    """Build per-request headers. The session already carries the fingerprint;
    this only adds the per-request Referer."""
    headers = {}
    if referer:
        headers["Referer"] = referer
    return headers


def _request_price_history(session, product_id, range_key, referer=None, timeout=15):
    """Returns (data, failure_reason). data is None when the request failed
    (transport error, non-200, bad JSON, or not the answer we know how to read)
    and failure_reason says why."""
    url = f"https://infinite-api.tcgplayer.com/price/history/{product_id}/detailed?range={range_key}"
    headers = _api_headers(referer)
    try:
        response = session.get(url, headers=headers, timeout=timeout)
    except requests.RequestException as e:
        logger.debug(f"API request failed for range={range_key}: {e}")
        return None, type(e).__name__

    if response.status_code != 200:
        logger.debug(f"API response {response.status_code} for range={range_key}")
        return None, f"HTTP {response.status_code}"

    try:
        data = response.json()
    except ValueError as e:
        logger.debug(f"API JSON decode failed for range={range_key}: {e}")
        return None, "invalid JSON"
    if not is_usual_answer(data, "marketPrice"):
        return None, "unexpected answer"
    return data, None


def fetch_price_history_json(session, product_id, range_key, referer=None, timeout=15):
    data, _ = _request_price_history(session, product_id, range_key, referer=referer, timeout=timeout)
    return data


def _to_date(date_str):
    try:
        return datetime.strptime(date_str, "%Y-%m-%d").date()
    except (TypeError, ValueError):
        return None


# How many days one bucket's price may stand for when the next bucket is
# missing. The same limit the site and main.py apply to a price: past it, a
# flat line would claim prices nobody recorded.
MAX_CARRY_DAYS = 14


def expand_buckets_to_daily(buckets, target_start_date=None, target_end_date=None):
    """Expand API bucket data into daily entries."""
    target_start = _to_date(target_start_date) if target_start_date else None
    target_end = _to_date(target_end_date) if target_end_date else None

    bucket_items = []
    for bucket in buckets or []:
        start_str = bucket.get("bucketStartDate")
        price_str = bucket.get("marketPrice")
        if not start_str or price_str is None:
            continue
        start_date = _to_date(start_str)
        if not start_date:
            continue
        try:
            price = float(str(price_str).replace(",", ""))
        except ValueError:
            continue
        if price <= 0:
            continue
        bucket_items.append({"start": start_date, "price": price})

    if not bucket_items:
        return []

    bucket_items.sort(key=lambda x: x["start"])

    expanded = []
    for idx, bucket in enumerate(bucket_items):
        start = bucket["start"]
        if idx + 1 < len(bucket_items):
            end = min(
                bucket_items[idx + 1]["start"] - timedelta(days=1),
                start + timedelta(days=MAX_CARRY_DAYS - 1),
            )
        else:
            end = start  # Last bucket: assume single day to avoid overfill

        if target_start and end < target_start:
            continue
        if target_end and start > target_end:
            continue

        if target_start:
            start = max(start, target_start)
        if target_end:
            end = min(end, target_end)
        if end < start:
            continue

        current = start
        while current <= end:
            expanded.append({
                "date": current.strftime("%Y-%m-%d"),
                "price": bucket["price"],
            })
            current += timedelta(days=1)

    return expanded


def ranges_covering(oldest_missing_date, today=None):
    """The smallest prefix of API_RANGE_CONFIG that reaches back far enough.

    Each range costs one request against a bot-sensitive endpoint, and the
    ranges are nested (month is inside quarter is inside annual), so pulling
    all four to patch a two-day hole from last week is three wasted requests.
    Returns the full list when the date is unknown or too old to bound.
    """
    if oldest_missing_date is None:
        return API_RANGE_CONFIG

    today = today or datetime.now(timezone.utc).date()
    age_days = (today - oldest_missing_date).days

    for idx, cfg in enumerate(API_RANGE_CONFIG):
        if age_days <= cfg["covers_days"]:
            return API_RANGE_CONFIG[: idx + 1]
    return API_RANGE_CONFIG


def extract_historical_prices_api(product_id, referer=None, preferred_variant=None, preferred_language=None,
                                  target_start_date=None, target_end_date=None, session=None,
                                  ranges=None):
    """
    Fetch historical prices from TCGPlayer's infinite-api and expand bucketed data to daily prices.
    Returns (entries, all_ranges_ok): a list of dicts with {date, price}, and
    a flag that is True only when every requested range got a usable API
    response. Callers need the flag to tell "TCGPlayer has no price history
    for this product" (no entries, all_ranges_ok) from a blocked or failed
    request (not all_ranges_ok); only the second is worth a retry.

    When a range fails, the days it covers are left out of the entries even if
    a coarser range has them: that would be a 3-day or weekly figure copied
    onto each day, and because later runs only fill empty days, the real daily
    price could never replace it.

    ranges defaults to every entry in API_RANGE_CONFIG. Pass a shorter prefix
    (see ranges_covering) to skip requests that cannot contain any date you
    still need — order must be preserved, since the merge below is first-wins
    and relies on finer granularity arriving first.
    """
    if not product_id:
        return [], False

    session = session or _create_session()

    deduped = {}
    all_ranges_ok = True
    # First day that a failed range should have answered for.
    unanswered_from = None

    for range_config in (ranges if ranges is not None else API_RANGE_CONFIG):
        data = None
        used_key = None
        failure_reason = None
        for key in range_config["keys"]:
            data, failure_reason = _request_price_history(
                session=session,
                product_id=product_id,
                range_key=key,
                referer=referer,
                timeout=RATE_LIMIT_CONFIG['timeout'],
            )
            if data is not None:
                used_key = key
                break

        if data is None:
            # Transport error, non-200, bad JSON or an unknown shape: retry.
            logger.warning(f"   No usable API response for {range_config['label']} ({failure_reason})")
            all_ranges_ok = False
            range_start = datetime.now(timezone.utc).date() - timedelta(days=range_config["covers_days"])
            unanswered_from = range_start.strftime("%Y-%m-%d")
            continue

        result = select_api_result(
            data,
            preferred_variant=preferred_variant,
            preferred_language=preferred_language,
        )
        if not result:
            # A 200 with an empty `result` is TCGPlayer's answer for a
            # product with no sales in the window (every range for an
            # out-of-stock vintage box). That is a complete answer with zero
            # prices, not a failure; treating it as one retried such
            # products three times each and grew the backoff without limit.
            logger.debug(f"No prices reported for {range_config['label']} (empty API result)")
            continue

        buckets = result.get("buckets") or []
        expanded = expand_buckets_to_daily(
            buckets=buckets,
            target_start_date=target_start_date,
            target_end_date=target_end_date,
        )

        for entry in expanded:
            if unanswered_from is not None and entry["date"] >= unanswered_from:
                continue
            if entry["date"] not in deduped:
                deduped[entry["date"]] = entry

        logger.debug(
            f"API {range_config['label']} ({used_key}) -> "
            f"{len(expanded)} daily entries (deduped total: {len(deduped)})"
        )

    return list(deduped.values()), all_ranges_ok


def fetch_products_paginated(batch_size=500):
    """
    Fetch all products from database using pagination to handle large datasets.
    Returns list of all products.
    """
    all_products = []
    offset = 0

    while True:
        # Explicit order: PostgREST row order is otherwise unspecified, and
        # the --forward/--reverse split slices this list by index — two
        # parallel runs must see the same ordering or products get missed.
        response = supabase.table("products")\
            .select("id, url, variant, set_id, sets(release_date)")\
            .order("id")\
            .range(offset, offset + batch_size - 1)\
            .execute()

        if not response.data:
            break

        all_products.extend(response.data)
        logger.debug(f"Fetched {len(response.data)} products (total: {len(all_products)})")

        if len(response.data) < batch_size:
            break  # Last page

        offset += batch_size

    return all_products


def fetch_existing_price_dates(product_id, start_date, end_date, batch_size=500):
    """
    Fetch existing price history dates for a product using pagination.
    Returns a set of date strings (YYYY-MM-DD format).
    """
    existing_dates = set()
    offset = 0

    while True:
        response = supabase.table("product_price_history")\
            .select("recorded_at")\
            .eq("product_id", product_id)\
            .gte("recorded_at", f"{start_date} 00:00:00")\
            .lte("recorded_at", f"{end_date} 23:59:59")\
            .range(offset, offset + batch_size - 1)\
            .execute()

        if not response.data:
            break

        for record in response.data:
            recorded_at = record.get('recorded_at', '')
            if recorded_at:
                # Handle both "YYYY-MM-DD HH:MM:SS" and "YYYY-MM-DDTHH:MM:SS" formats
                date_str = recorded_at.split(' ')[0].split('T')[0]
                existing_dates.add(date_str)

        if len(response.data) < batch_size:
            break  # Last page

        offset += batch_size

    return existing_dates


def fetch_newest_price_date(product_id):
    """The day (YYYY-MM-DD) of a product's newest stored price, today included, or None without any."""
    rows = supabase.table("product_price_history")\
        .select("recorded_at")\
        .eq("product_id", product_id)\
        .order("recorded_at", desc=True, nullsfirst=False)\
        .limit(1)\
        .execute().data
    return str(rows[0]["recorded_at"])[:10] if rows else None


# Before a batch that failed for a passing reason is sent once more.
DB_RETRY_DELAY_SECONDS = 2


def batch_insert_price_history(entries, batch_size=100):
    """
    Insert price history entries in batches to avoid N+1 query pattern.
    Duplicates are prevented at the application level by filtering existing dates.
    A database that is away (a time-out, a 5xx) gets one more try and then costs
    all remaining entries: asking for each row by itself would only wait longer.
    Returns tuple of (inserted_count, failed_count).
    """
    inserted_count = 0
    failed_count = 0

    for i in range(0, len(entries), batch_size):
        batch = entries[i:i + batch_size]
        try:
            try:
                supabase.table("product_price_history").insert(batch).execute()
            except Exception as e:
                if not is_passing_failure(e):
                    raise
                logger.warning(f"Batch insert failed, trying once more: {e}")
                time.sleep(DB_RETRY_DELAY_SECONDS)
                supabase.table("product_price_history").insert(batch).execute()
            inserted_count += len(batch)
            logger.debug(f"Batch inserted {len(batch)} records")
        except Exception as e:
            logger.error(f"Batch insert failed: {e}")
            if is_passing_failure(e):
                return inserted_count, failed_count + len(entries) - i
            # Fall back to individual inserts for this batch
            for entry in batch:
                try:
                    supabase.table("product_price_history").insert(entry).execute()
                    inserted_count += 1
                except Exception as inner_e:
                    if "23505" in str(inner_e):
                        # The day already has a price (the scraper or another
                        # backfill wrote it meanwhile). Nothing is missing.
                        logger.debug(f"{entry.get('recorded_at', 'unknown')} already has a price")
                        continue
                    logger.error(f"Individual insert failed for {entry.get('recorded_at', 'unknown')}: {inner_e}")
                    failed_count += 1

    return inserted_count, failed_count


def backfill_prices(start_idx=None, end_idx=None, reverse=False, days=365, checkpoint_file=None,
                    gaps_only=False, product_ids=None):
    """
    Main function to backfill historical prices for all products with robust error handling
    Checks for last N days of data, accounting for product release dates

    Args:
        start_idx: Starting product index (0-based, inclusive)
        end_idx: Ending product index (exclusive)
        reverse: If True, process products in reverse order
        days: Number of days to backfill (default: 365, max supported by TCGPlayer)
        checkpoint_file: Path to checkpoint file for resume capability
        product_ids: Optional iterable of DB product ids; when given, only
            those products are processed (index range is ignored)

    Returns True when every product asked for is done, False when one failed,
    does not exist, or was never reached.
    """
    # Validate days parameter
    if days > 365:
        logger.warning(f"TCGPlayer only supports up to 365 days of history. Adjusting from {days} to 365.")
        days = 365

    utc_now = datetime.now(timezone.utc).date()
    yesterday = utc_now - timedelta(days=1)
    days_ago = yesterday - timedelta(days=days)

    target_end_date = yesterday.strftime("%Y-%m-%d")
    target_start_date = days_ago.strftime("%Y-%m-%d")

    logger.info(f"Starting historical price backfill for last {days} days")
    logger.info(f"Browser profile: {ACTIVE_PROFILE['User-Agent'][:60]}...")
    logger.info(f"Using UTC timezone - End date: {target_end_date} (yesterday)")
    logger.info(f"Date range: {target_start_date} to {target_end_date}")

    # Initialize checkpoint manager
    checkpoint = CheckpointManager(checkpoint_file)
    logger.info(f"Checkpoint file: {checkpoint.checkpoint_file}")

    # Initialize rate limiter
    rate_limiter = RateLimiter()

    # Get all products from database using pagination
    all_products = fetch_products_paginated()

    # Apply explicit product ids or index range if specified
    missing = []
    if product_ids:
        wanted = set(product_ids)
        products = [p for p in all_products if p["id"] in wanted]
        missing = sorted(wanted - {p["id"] for p in products})
        if missing:
            logger.warning(f"Product ids not found in products table: {missing}")
        range_info = f" (ids {sorted(wanted)})"
    elif start_idx is not None or end_idx is not None:
        start = start_idx or 0
        end = end_idx or len(all_products)
        products = all_products[start:end]
        range_info = f" (indices {start}-{end-1})"
    else:
        products = all_products
        range_info = ""

    # Reverse the products list if requested
    if reverse:
        products = list(reversed(products))
        direction = "REVERSE"
    else:
        direction = "FORWARD"

    logger.info(f"Found {len(products)} products to process{range_info} [{direction}]")

    # Filter out already processed products from checkpoint
    products_to_process = [p for p in products if not checkpoint.is_processed(p["id"])]
    already_processed = len(products) - len(products_to_process)

    if already_processed > 0:
        logger.info(f"Skipping {already_processed} already processed products from checkpoint")
        logger.info(f"{len(products_to_process)} products remaining")

    session_product_count = 0
    failed_in_a_row = 0
    later_days = {}  # product id -> days after its newest stored price, left out
    not_visited = None  # a number once the run stopped before the last product
    idx = 0
    api_session = None

    try:
        api_session = _create_session()

        for idx, product in enumerate(products_to_process, 1):
            if failed_in_a_row >= RATE_LIMIT_CONFIG['max_consecutive_failures']:
                logger.error(
                    f"{failed_in_a_row} products in a row failed; TCGPlayer or the "
                    f"database is probably blocking or down. Stopping."
                )
                idx -= 1
                not_visited = len(products_to_process) - idx
                break
            product_id = product["id"]
            url = product["url"]
            variant = product.get("variant")
            tcgplayer_product_id = extract_tcgplayer_product_id(url)
            preferred_language = extract_preferred_language(url)

            if not tcgplayer_product_id:
                logger.warning(f"   Missing TCGPlayer product ID in URL for product {product_id}, skipping")
                checkpoint.mark_failed(product_id)
                checkpoint.update_stats(failed=1)
                continue

            # Get release_date from the joined sets table
            release_date_str = None
            sets_data = product.get("sets")
            if sets_data and isinstance(sets_data, dict):
                release_date_str = sets_data.get("release_date")

            variant_info = f" (Variant: {variant})" if variant else ""
            logger.info(f"[{idx}/{len(products_to_process)}] Processing product ID {product_id}{variant_info}...")

            # === Session recycling to avoid detection ===
            session_product_count += 1
            if session_product_count >= RATE_LIMIT_CONFIG['session_recycle_after']:
                logger.info(f"Recycling API session (processed {session_product_count} products)")
                try:
                    api_session.close()
                except Exception:
                    pass
                time.sleep(random.uniform(1, 3))
                api_session = _create_session()
                session_product_count = 0

            # === Calculate the actual start date based on release date ===
            product_start_date = target_start_date
            release_date = None

            if release_date_str:
                try:
                    # Parse release date (handle various formats)
                    if 'T' in release_date_str:
                        release_date = datetime.fromisoformat(release_date_str.replace('Z', '+00:00')).date()
                    else:
                        release_date = datetime.strptime(release_date_str.split(' ')[0], "%Y-%m-%d").date()

                    # Use the later of: (N days ago) or (release date)
                    n_days_ago_date = datetime.strptime(target_start_date, "%Y-%m-%d").date()
                    if release_date > n_days_ago_date:
                        product_start_date = release_date.strftime("%Y-%m-%d")
                        logger.info(f"   Product released {release_date}, expecting data from {product_start_date}")
                    elif release_date > datetime.strptime(target_end_date, "%Y-%m-%d").date():
                        logger.info(f"   Skipping - product released {release_date} (after target range)")
                        checkpoint.mark_processed(product_id)
                        checkpoint.update_stats(skipped=1)
                        continue
                except Exception as e:
                    logger.warning(f"   Could not parse release_date '{release_date_str}': {e}")

            # === Check if this product already has COMPLETE data for ALL days in expected range ===
            oldest_missing = None
            try:
                # Use paginated query to handle products with many price records
                existing_dates = fetch_existing_price_dates(product_id, product_start_date, target_end_date)

                # Calculate expected number of days based on product's actual date range
                start_dt = datetime.strptime(product_start_date, "%Y-%m-%d").date()
                end_dt = datetime.strptime(target_end_date, "%Y-%m-%d").date()
                expected_days = (end_dt - start_dt).days + 1

                # Check if we have all days
                if len(existing_dates) >= expected_days:
                    logger.info(f"   Skipping - already has complete data ({len(existing_dates)}/{expected_days} days)")
                    checkpoint.mark_processed(product_id)
                    checkpoint.update_stats(skipped=1)
                    continue
                elif len(existing_dates) > 0:
                    logger.info(f"   Has partial data ({len(existing_dates)}/{expected_days} days) - will fill missing dates")
                newest_stored = fetch_newest_price_date(product_id)

                # Oldest date we actually still need, so we can skip API
                # ranges that cannot possibly contain it.
                cursor_d = start_dt
                while cursor_d <= end_dt:
                    if cursor_d.strftime("%Y-%m-%d") not in existing_dates:
                        oldest_missing = cursor_d
                        break
                    cursor_d += timedelta(days=1)
            except Exception as e:
                # Without the stored days nothing can be filled safely.
                logger.error(f"   Could not read the stored prices of product {product_id}: {e}")
                checkpoint.mark_failed(product_id)
                checkpoint.update_stats(failed=1)
                failed_in_a_row += 1
                continue

            # === Retry logic for API fetch ===
            # Every range has to answer; a partial answer is retried. An
            # empty answer from every range means TCGPlayer has no price
            # history for the product, and asking again changes nothing.
            historical_data = None
            ranges_ok = False
            for attempt in range(1, RATE_LIMIT_CONFIG['max_retries'] + 1):
                try:
                    # Apply rate limiting before request
                    rate_limiter.wait()

                    logger.debug(
                        f"   Fetching historical prices via API (attempt {attempt}/{RATE_LIMIT_CONFIG['max_retries']})..."
                    )

                    fetch_ranges = ranges_covering(oldest_missing) if gaps_only else None
                    if gaps_only and fetch_ranges is not None and len(fetch_ranges) < len(API_RANGE_CONFIG):
                        logger.info(
                            f"   Gap-only: oldest missing {oldest_missing}, "
                            f"fetching {[r['label'] for r in fetch_ranges]} "
                            f"instead of all {len(API_RANGE_CONFIG)} ranges"
                        )

                    historical_data, ranges_ok = extract_historical_prices_api(
                        ranges=fetch_ranges,
                        product_id=tcgplayer_product_id,
                        referer=url,
                        preferred_variant=variant,
                        preferred_language=preferred_language,
                        target_start_date=product_start_date,
                        target_end_date=target_end_date,
                        session=api_session,
                    )

                    if ranges_ok:
                        rate_limiter.reset_errors()
                        break
                    else:
                        logger.warning(
                            f"   Incomplete API data on attempt {attempt} "
                            f"({len(historical_data or [])} days from the ranges that responded)"
                        )
                        if attempt < RATE_LIMIT_CONFIG['max_retries']:
                            # rate_limiter.wait() applies the backoff before
                            # the next attempt; no second sleep here.
                            rate_limiter.record_error()
                            logger.info(f"   Retrying in about {rate_limiter.backoff_seconds()}s...")

                except Exception as e:
                    logger.error(f"   Unexpected error on attempt {attempt}: {e}")
                    rate_limiter.record_error()
                    continue

            if not historical_data and ranges_ok:
                logger.info(f"   TCGPlayer returned no prices for product {product_id} (empty API result), skipping")
                checkpoint.mark_processed(product_id)
                checkpoint.update_stats(skipped=1)
                failed_in_a_row = 0
                continue

            if not historical_data:
                logger.error(f"   Failed to extract data for product {product_id} after {RATE_LIMIT_CONFIG['max_retries']} attempts")
                checkpoint.mark_failed(product_id)
                checkpoint.update_stats(failed=1)
                failed_in_a_row += 1
                continue

            # What the ranges that did answer hold is worth keeping, but the
            # product is only done when all of them answered: --resume skips
            # processed products.
            if not ranges_ok:
                logger.error(
                    f"   Incomplete data for product {product_id}; storing what is certain. "
                    f"A resume will retry it."
                )
                checkpoint.mark_failed(product_id)
                checkpoint.update_stats(failed=1)

            # Filter to only dates in our target range (respecting release date)
            filtered_data = [
                entry for entry in historical_data
                if product_start_date <= entry['date'] <= target_end_date
            ]

            if not filtered_data:
                logger.info(f"   No data in target date range for product {product_id}")
                failed_in_a_row = 0
                if ranges_ok:
                    checkpoint.mark_processed(product_id)
                    checkpoint.update_stats(skipped=1)
                continue

            # Filter out dates that already exist
            new_entries = [entry for entry in filtered_data if entry['date'] not in existing_dates]

            # Only days before the newest stored price. The site shows
            # products.usd_price as long as the newest history row agrees with
            # it; a later day written here would take the current price of the
            # product off the site until the scraper has visited it again.
            if newest_stored is not None:
                fillable = [entry for entry in new_entries if entry['date'] < newest_stored]
                if len(fillable) < len(new_entries):
                    later_days[product_id] = len(new_entries) - len(fillable)
                    logger.info(
                        f"   Leaving out {later_days[product_id]} day(s) after the newest "
                        f"stored price ({newest_stored})"
                    )
                new_entries = fillable

            if not new_entries:
                logger.info(f"   Nothing to fill for product {product_id}")
                failed_in_a_row = 0
                if ranges_ok:
                    checkpoint.mark_processed(product_id)
                    checkpoint.update_stats(skipped=1)
                continue

            logger.info(f"   Inserting {len(new_entries)} new prices (skipping {len(filtered_data) - len(new_entries)} existing)...")

            # Prepare batch entries
            batch_entries = [
                {
                    "product_id": product_id,
                    "usd_price": entry['price'],
                    "recorded_at": f"{entry['date']} 12:00:00"  # Use noon as timestamp
                }
                for entry in new_entries
            ]

            # Batch insert
            inserted_count, failed_count = batch_insert_price_history(batch_entries)

            if failed_count > 0:
                logger.warning(
                    f"   Inserted {inserted_count} records, {failed_count} failed for product "
                    f"{product_id} (will be retried on resume)"
                )
                checkpoint.update_stats(inserted=inserted_count, failed=failed_count)
                checkpoint.mark_failed(product_id)
                failed_in_a_row += 1
            else:
                failed_in_a_row = 0
                logger.info(f"   Inserted {inserted_count} new records for product {product_id}")
                checkpoint.update_stats(inserted=inserted_count)

            if ranges_ok and failed_count == 0:
                checkpoint.mark_processed(product_id)

    except KeyboardInterrupt:
        logger.info("\n\nInterrupted by user. Progress saved to checkpoint.")
        idx = max(idx - 1, 0)  # the product in progress was not finished
        not_visited = len(products_to_process) - idx

    finally:
        if api_session:
            try:
                api_session.close()
            except Exception:
                pass

    # Print final statistics
    stats = checkpoint.data['stats']
    unfinished = [p["id"] for p in products_to_process[:idx] if not checkpoint.is_processed(p["id"])]
    logger.info("="*60)
    if not_visited is not None:
        logger.error(f"Backfill stopped early: {not_visited} of {len(products_to_process)} products not visited")
    if unfinished:
        logger.error(f"{len(unfinished)} product(s) failed: {', '.join(map(str, unfinished))}")
    # The same products and requests again: without its flags a resume covers
    # all products, and asks four ranges for each instead of one.
    scope = (f"--products {','.join(map(str, product_ids))} " if product_ids
             else "--reverse " if reverse else "--forward " if end_idx is not None else "")
    if gaps_only:
        scope += "--gaps-only "
    if not_visited is not None or unfinished:
        logger.error(f"Resume with: python backfill_historical_prices.py {scope}--resume {checkpoint.checkpoint_file}")
    if missing:
        logger.error(f"Product ids not found in products table: {missing}")
    if later_days:
        logger.warning(
            f"Left out {sum(later_days.values())} day(s) after the newest stored price of "
            f"{len(later_days)} product(s): the scraper has to store their current price first. "
            f"Run ./run_scraper.sh, then: python backfill_historical_prices.py {scope}".rstrip()
        )
    finished = not_visited is None and not unfinished and not missing
    if finished:
        logger.info("Backfill Complete!" if not later_days else "Backfill complete, except for the days left out.")
    logger.info(f"  Total inserted: {stats['total_inserted']} price records")
    logger.info(f"  Total skipped:  {stats['total_skipped']} products")
    logger.info(f"  Total failed:   {stats['total_failed']} operations")
    logger.info(f"  Checkpoint:     {checkpoint.checkpoint_file}")
    logger.info("="*60)
    return finished


if __name__ == "__main__":
    parser = argparse.ArgumentParser(
        description="Backfill 365 days of historical price data from TCGPlayer (automatic)",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog="""
Examples:
  # Process all products (default):
  python backfill_historical_prices.py

  # Run forward direction (first half):
  python backfill_historical_prices.py --forward

  # Run reverse direction (second half):
  python backfill_historical_prices.py --reverse

  # Run both in parallel for maximum speed:
  Terminal 1: python backfill_historical_prices.py --forward
  Terminal 2: python backfill_historical_prices.py --reverse

  # Only specific products (DB ids):
  python backfill_historical_prices.py --products 503,504,505

  # Resume from checkpoint:
  python backfill_historical_prices.py --resume checkpoint_20250109_143022.json

  # Enable debug logging:
  python backfill_historical_prices.py --debug
        """
    )

    parser.add_argument("--forward", action="store_true",
                        help="Process first half of products in forward order")
    parser.add_argument("--reverse", action="store_true",
                        help="Process second half of products in reverse order")
    parser.add_argument("--resume", type=str, default=None,
                        help="Resume from checkpoint file")
    parser.add_argument("--products", type=str, default=None,
                        help="Comma-separated DB product ids to process (overrides --forward/--reverse)")
    parser.add_argument("--gaps-only", action="store_true",
                        help="Only request the API ranges needed to reach each "
                             "product's oldest missing date (far fewer requests "
                             "when filling recent holes)")
    parser.add_argument("--debug", action="store_true",
                        help="Enable debug logging")

    args = parser.parse_args()

    # Set logging level based on debug flag
    if args.debug:
        logger.setLevel(logging.DEBUG)

    # Always use maximum 365 days
    days = 365

    product_ids = None
    if args.products:
        try:
            product_ids = [int(x) for x in args.products.split(",") if x.strip()]
        except ValueError:
            parser.error("--products must be comma-separated integer ids")

    # Determine range based on flags
    if product_ids:
        start_idx = None
        end_idx = None
        reverse = False
        logger.info(f"PRODUCTS MODE: Processing {len(product_ids)} product id(s)")
    elif args.forward or args.reverse:
        # Get total product count first to calculate midpoint
        response = supabase.table("products").select("id", count="exact").execute()
        total_count = response.count or len(response.data)
        midpoint = total_count // 2

        if args.forward:
            # First half, forward order
            start_idx = 0
            end_idx = midpoint
            reverse = False
            logger.info(f"FORWARD MODE: Processing products 0 to {end_idx-1} (first half)")
        else:  # args.reverse
            # Second half, reverse order
            start_idx = midpoint
            end_idx = total_count
            reverse = True
            logger.info(f"REVERSE MODE: Processing products {end_idx-1} down to {start_idx} (second half)")
    else:
        # Default: process all products
        start_idx = None
        end_idx = None
        reverse = False
        logger.info("Processing ALL products")

    finished = backfill_prices(
        start_idx=start_idx,
        end_idx=end_idx,
        reverse=reverse,
        days=days,
        checkpoint_file=args.resume,
        gaps_only=args.gaps_only,
        product_ids=product_ids,
    )
    sys.exit(0 if finished else 1)
