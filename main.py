import ipaddress
import logging
import math
import os
import platform
import random
import shutil
import signal
import socket
import sys
import tempfile
import time
import warnings
import re

import requests
from collections import Counter
from datetime import date, datetime, timedelta, timezone
from selenium import webdriver
from selenium.webdriver.chrome.options import Options
from selenium.webdriver.chrome.service import Service
from selenium.common.exceptions import TimeoutException
from selenium.webdriver.common.by import By
from typing import NamedTuple
from urllib.parse import urlparse, parse_qs
from urllib3.exceptions import NotOpenSSLWarning
from webdriver_manager.chrome import ChromeDriverManager
from webdriver_manager.core.download_manager import WDMDownloadManager
from webdriver_manager.core.http import WDMHttpClient

# Pillow 13 (the first release with the 2026-10-21 security fixes) requires
# Python 3.11+. Fail loudly instead of running from an old venv that may still
# hold a vulnerable Pillow. Keep in sync with README "Prerequisites".
if sys.version_info < (3, 11):
    raise SystemExit(
        f"Pokefin needs Python 3.11+, found {sys.version.split()[0]}. "
        "Recreate the venv with a newer Python and run: pip install -r requirements.txt"
    )

from browser_env import chrome_needs_no_sandbox, scrubbed_browser_env
from database import connect, is_passing_failure
from revalidate_hook import REFUSED, should_revalidate_site, trigger_site_revalidation
from secrets_loader import load_supabase_credentials
from tcgplayer_api import pinned_languages, select_api_result

SUPABASE_URL, SUPABASE_KEY = load_supabase_credentials()

# === Image fetch hardening ===
IMAGE_MAX_BYTES = 8 * 1024 * 1024  # 8 MiB
IMAGE_ALLOWED_EXTS = {"jpg", "jpeg", "png", "webp"}
IMAGE_ALLOWED_MIMES = {"image/jpeg", "image/png", "image/webp"}
# Magic numbers (file signatures) for the formats we accept.
IMAGE_MAGIC_BYTES: list[tuple[bytes, str]] = [
    (b"\xff\xd8\xff", "jpeg"),
    (b"\x89PNG\r\n\x1a\n", "png"),
    (b"RIFF", "webp"),  # WEBP RIFF header; full check below
]
IMAGE_HOST_ALLOWLIST = {
    # Known image hosts the scraper is expected to fetch from. Add
    # entries here when a legitimate new source appears.
    "tcgplayer.com",
    "www.tcgplayer.com",
    "product-images.tcgplayer.com",
    "static.tcgplayer.com",
    "tcgplayer-cdn.tcgplayer.com",
}


def _host_is_allowed(host: str) -> bool:
    if not host:
        return False
    host = host.lower()
    if host in IMAGE_HOST_ALLOWLIST:
        return True
    # Accept any *.tcgplayer.com to keep the list small.
    return host.endswith(".tcgplayer.com")


def _ip_is_safe(host: str) -> bool:
    """Resolve host and refuse private/loopback/link-local addresses."""
    try:
        infos = socket.getaddrinfo(host, None)
    except socket.gaierror:
        return False
    for info in infos:
        addr = info[4][0]
        try:
            ip = ipaddress.ip_address(addr)
        except ValueError:
            return False
        if (
            ip.is_private
            or ip.is_loopback
            or ip.is_link_local
            or ip.is_multicast
            or ip.is_reserved
            or ip.is_unspecified
        ):
            return False
    return True


# Product images are content-stable per product id and the scraper only
# rewrites one when the artwork actually changes, so they can be cached hard.
# NOTE: storage3 does send this as `max-age=<n>`, but Supabase Storage on the
# free plan overrides it and serves every object as `cache-control: no-cache`
# (verified by uploading a fresh object with this value and reading the
# response headers back). Objects do carry ETags, so repeat views still cost
# only a 304 rather than a re-download. This value is correct and will take
# effect if the project moves to a plan with CDN caching; until then the real
# saving comes from the thumbnail derivatives below.
IMAGE_CACHE_CONTROL_SECONDS = "604800"  # 7 days

# List views paint these into 24-56px boxes, so a 256px longest side is ample
# and lands around 8x smaller than the 743x1000 originals.
THUMBNAIL_MAX_EDGE = 256
THUMBNAIL_QUALITY = 78
# A thumbnail source whose header declares more pixels than this is refused
# before it is decoded (review F136). The download cap and the magic-byte
# check bound the bytes fetched, not the decoded size. Real TCGplayer product
# images are about 1000 x 1000.
THUMBNAIL_MAX_SOURCE_PIXELS = 20_000_000

# Pillow decoders build_thumbnail may use. Image.open otherwise sniffs every
# format Pillow knows (TIFF, GIF, EPS via Ghostscript, MSP, XBM, ...), and
# backfill_thumbnails.py passes raw downloaded bytes with no magic-byte check.
# Keep in sync with IMAGE_ALLOWED_MIMES.
THUMBNAIL_SOURCE_FORMATS = ("JPEG", "PNG", "WEBP")


def thumbnail_object_path(product_id) -> str:
    """Storage path of a product's thumbnail derivative.

    Mirrored in frontend/app/components/ProductPrices/shared/ProductImage.tsx,
    which derives this path from the full image URL. Keep both in sync.
    """
    return f"products/{product_id}_thumb.webp"


def build_thumbnail(image_bytes: bytes):
    """Resize image bytes into a small WebP thumbnail.

    Returns WebP bytes, or None if Pillow is unavailable or the image cannot
    be decoded — callers must treat the thumbnail as strictly optional.
    """
    try:
        import io

        from PIL import Image as PILImage
    except ImportError:
        logger.debug("Pillow not installed; skipping thumbnail generation")
        return None

    try:
        with PILImage.open(io.BytesIO(image_bytes), formats=THUMBNAIL_SOURCE_FORMATS) as img:
            # PILImage.open reads only the header, so the size is known
            # before any pixel is decoded.
            width, height = img.size
            if width * height > THUMBNAIL_MAX_SOURCE_PIXELS:
                logger.warning(
                    "Thumbnail source declares %dx%d pixels; refusing to decode",
                    width, height,
                )
                return None
            # PNG and WebP are accepted sources and may carry alpha. Going
            # straight to RGB drops the alpha channel and leaves fully
            # transparent pixels black, which would paint black boxes and
            # halos onto the white product cards. Composite onto white first
            # so transparency blends into the card background instead.
            if img.mode in ("RGBA", "LA", "PA") or "transparency" in img.info:
                rgba = img.convert("RGBA")
                canvas = PILImage.new("RGB", rgba.size, (255, 255, 255))
                canvas.paste(rgba, mask=rgba.split()[-1])
                img = canvas
            else:
                img = img.convert("RGB")
            img.thumbnail((THUMBNAIL_MAX_EDGE, THUMBNAIL_MAX_EDGE))
            out = io.BytesIO()
            img.save(out, format="WEBP", quality=THUMBNAIL_QUALITY, method=6)
            return out.getvalue()
    except Exception as e:
        logger.debug(f"Thumbnail generation failed: {e}")
        return None


def upload_thumbnail(product_id, image_bytes: bytes = None, thumb_bytes: bytes = None) -> bool:
    """Generate and upload a product's thumbnail. Never raises.

    Pass thumb_bytes when the caller has already built the derivative — the
    WebP encode uses method=6, which is deliberately slow, so re-encoding it
    here would double the CPU cost of a full-catalogue backfill. Otherwise
    pass image_bytes and the derivative is built here.

    Returns True when a thumbnail was stored. The frontend falls back to the
    full-size image whenever the thumbnail is missing, so a failure here
    degrades bandwidth, never correctness.
    """
    thumb = thumb_bytes if thumb_bytes is not None else build_thumbnail(image_bytes)
    if not thumb:
        return False
    source_size = len(image_bytes) if image_bytes is not None else len(thumb)
    try:
        supabase.storage.from_("product-images").upload(
            thumbnail_object_path(product_id),
            thumb,
            {
                "content-type": "image/webp",
                "cache-control": IMAGE_CACHE_CONTROL_SECONDS,
                "upsert": "true",
            },
        )
        logger.debug(
            f"Uploaded thumbnail for product {product_id} "
            f"({source_size} -> {len(thumb)} bytes)"
        )
        return True
    except Exception as e:
        logger.warning(f"   Small picture of product {product_id} could not be stored: {e}")
        return False


def _detect_image_format(buf: bytes) -> str | None:
    if len(buf) < 12:
        return None
    if buf.startswith(b"\xff\xd8\xff"):
        return "jpeg"
    if buf.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png"
    if buf.startswith(b"RIFF") and buf[8:12] == b"WEBP":
        return "webp"
    return None

# === Silence SSL warning from urllib3 ===
warnings.simplefilter("ignore", NotOpenSSLWarning)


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


# TCGplayer's price-history ranges, finest first, with the length of one
# bucket in days. "month" carries the 30 daily buckets sales volume needs.
RANGE_BUCKET_DAYS = {"month": 1, "quarter": 3, "semi-annual": 7, "annual": 7}
# Days covered by "month", today included.
SALES_WINDOW_DAYS = 30

# A price whose newest TCGplayer bucket is older than this is not today's
# price and is never recorded as one: the site dates a price by its history
# row, so recording it would present a months-old number as fresh every day.
# Keep in sync with PRICE_STALENESS_TOLERANCE_DAYS in
# frontend/app/lib/marketPulse.ts and with migrations/0023.
PRICE_STALENESS_TOLERANCE_DAYS = 14

# Pause before the one retry of a request that failed for a passing reason.
API_RETRY_DELAY_SECONDS = 2


def _request_price_range(session, product_id, range_key, headers):
    """
    One price-history request, retried once on a timeout, a 429 or a 5xx.

    Returns (data, None) for an answer, or (None, reason) when TCGplayer
    refused or failed. The two must stay apart: an empty answer means "nothing
    sold", a refusal means "we do not know".
    """
    url = f"https://infinite-api.tcgplayer.com/price/history/{product_id}/detailed?range={range_key}"
    reason = None
    for attempt in (1, 2):
        if attempt > 1:
            time.sleep(API_RETRY_DELAY_SECONDS)
        try:
            response = session.get(url, headers=headers, timeout=15)
        except Exception as e:
            reason = type(e).__name__
            continue
        if response.status_code != 200:
            reason = f"HTTP {response.status_code}"
            if response.status_code in (408, 429) or response.status_code >= 500:
                continue
            return None, reason
        try:
            data = response.json()
        except Exception:
            reason = "invalid JSON"
            continue
        if not isinstance(data, dict) or "result" not in data:
            return None, "unexpected answer"
        return data, None
    return None, reason


def _bucket_start(bucket):
    """The start date of a bucket, or None when it is missing or malformed."""
    if not isinstance(bucket, dict):
        return None
    try:
        return datetime.strptime(str(bucket.get("bucketStartDate")), "%Y-%m-%d").date()
    except ValueError:
        return None


def _newest_priced_bucket(buckets):
    """(price, start date) of the newest bucket with a usable price, or (None, None)."""
    newest_price, newest_start = None, None
    for bucket in buckets:
        start = _bucket_start(bucket)
        if start is None or (newest_start is not None and start <= newest_start):
            continue
        price = _parse_bucket_price(bucket.get("marketPrice"))
        if price is not None:
            newest_price, newest_start = price, start
    return newest_price, newest_start


def fetch_latest_market_data_from_api(session, product_id, referer=None,
                                      preferred_variant=None, preferred_language=None,
                                      today=None):
    """
    Fetch latest market data from TCGPlayer's infinite-api endpoint.
    Returns a dict with:
      - "status": "ok"       a price recent enough to record as today's
                  "stale"    the newest price is older than
                             PRICE_STALENESS_TOLERANCE_DAYS
                  "none"     every range answered and none has a price
                  "refused"  a request failed, so the price is unknown
      - "price": the price to record, or None unless status is "ok".
      - "price_date": last day covered by the newest priced bucket, or None.
      - "daily_buckets": raw daily buckets of the "month" range that can be
        stored as daily sales (quarter is 3-day, semi-annual/annual are weekly
        and must never be stored as daily), else an empty list.
      - "no_sales_last_month": True when TCGplayer answered that nothing sold
        in the last 30 days for a product it does report on. False for a
        product it has no data for at all, and whenever that is unknown.
      - "reason": why the request failed, for status "refused".

    A coarser range is asked only after every finer one ANSWERED without a
    price. After a refusal the visit stops: a weekly bucket is not today's
    price, the product stays due, and the next run asks again.
    """
    result = {
        "status": "none",
        "price": None,
        "price_date": None,
        "daily_buckets": [],
        "no_sales_last_month": False,
        "reason": None,
    }
    if not product_id:
        return result

    today = today or datetime.now(timezone.utc).date()
    headers = {
        "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        "Accept": "application/json, text/plain, */*",
        "Origin": "https://www.tcgplayer.com",
    }
    if referer:
        headers["Referer"] = referer

    month_is_empty = False

    for key, bucket_days in RANGE_BUCKET_DAYS.items():
        data, reason = _request_price_range(session, product_id, key, headers)
        if data is None:
            result["status"] = "refused"
            result["reason"] = f"{reason} for range={key}"
            result["no_sales_last_month"] = False
            return result

        selected = select_api_result(
            data,
            preferred_variant=preferred_variant,
            preferred_language=preferred_language,
        )
        if selected is None and data.get("result"):
            logger.info(
                f"   TCGplayer has no {preferred_language} data for range={key}; "
                f"other languages are ignored"
            )
        buckets = (selected or {}).get("buckets") or []
        price, start = _newest_priced_bucket(buckets)

        if key == "month":
            # A result without the key "buckets" says nothing about sales.
            month_is_empty = not buckets and (selected is None or "buckets" in selected)
            # A day without a readable count is left out: it would replace the
            # count that an earlier run stored for that day.
            result["daily_buckets"] = [
                b for b in buckets
                if _bucket_start(b) and _parse_bucket_count(b.get("quantitySold")) is not None
            ]
        elif buckets and month_is_empty:
            # TCGplayer reports on this product, so its empty month means zero
            # sales, unless this range has a sale that may fall inside the same
            # 30 days. A bucket counts when any of its days does: the sale can
            # be on any of them. So does one whose date cannot be read.
            window_start = today - timedelta(days=SALES_WINDOW_DAYS - 1)
            contradicted = any(
                _bucket_start(b) is None
                or (
                    _bucket_start(b) + timedelta(days=bucket_days - 1) >= window_start
                    and _parse_bucket_count(b.get("quantitySold")) != 0
                )
                for b in buckets
            )
            result["no_sales_last_month"] = not contradicted
            month_is_empty = not contradicted  # a coarser range cannot undo that

        if price is not None:
            last_day = min(start + timedelta(days=bucket_days - 1), today)
            result["price_date"] = last_day
            if (today - last_day).days > PRICE_STALENESS_TOLERANCE_DAYS:
                result["status"] = "stale"
            else:
                result["status"] = "ok"
                result["price"] = price
            return result

    return result


def zero_sales_rows(product_id, today):
    """
    One zero row per complete day of the last 30 for a product TCGplayer says
    sold nothing. Today is left out: it is not over yet.
    """
    return [
        {
            "product_id": product_id,
            "bucket_date": (today - timedelta(days=age)).isoformat(),
            "granularity": "day",
            "quantity_sold": 0,
            "transaction_count": 0,
        }
        for age in range(SALES_WINDOW_DAYS - 1, 0, -1)
    ]


def _parse_bucket_count(value):
    """Parse a count field ('3', '1,234', 3) to a non-negative int or None."""
    if value is None:
        return None
    try:
        count = int(float(str(value).replace(",", "")))
    except (TypeError, ValueError, OverflowError):
        return None
    if count < 0:
        return None
    return count


def _parse_bucket_price(value):
    """Parse a price field ('147.24', '1,499.99') to a positive finite float or None."""
    if value is None:
        return None
    try:
        price = float(str(value).replace(",", ""))
    except (TypeError, ValueError):
        return None
    if price <= 0 or not math.isfinite(price):
        return None
    return price


def parse_daily_sales_buckets(buckets, product_id):
    """
    Convert raw daily buckets from the infinite-api (range=month) into
    upsert-ready product_sales_history rows (granularity='day').

    Defensive parsing: API numeric values are strings, possibly with
    commas. Buckets with a missing/invalid bucketStartDate are skipped;
    negative counts and non-positive prices become None. Today's partial
    bucket is included on purpose — the daily upsert self-corrects it on
    later runs.
    """
    rows = []
    for bucket in buckets or []:
        if not isinstance(bucket, dict):
            continue
        date_str = bucket.get("bucketStartDate")
        if not date_str:
            continue
        try:
            bucket_date = datetime.strptime(str(date_str), "%Y-%m-%d").date()
        except (TypeError, ValueError):
            continue

        rows.append({
            "product_id": product_id,
            "bucket_date": bucket_date.strftime("%Y-%m-%d"),
            "granularity": "day",
            "quantity_sold": _parse_bucket_count(bucket.get("quantitySold")),
            "transaction_count": _parse_bucket_count(bucket.get("transactionCount")),
            "low_sale_price": _parse_bucket_price(bucket.get("lowSalePrice")),
            "high_sale_price": _parse_bucket_price(bucket.get("highSalePrice")),
            "market_price": _parse_bucket_price(bucket.get("marketPrice")),
        })
    return rows


def _fetch_listings_snapshot_once(session, tcgplayer_product_id, referer=None,
                                  language_filter=None, refusals=None):
    """
    Issue one mp-search-api listings request. Returns a dict with
    active_listings (int|None), total_quantity_available (int|None) and
    lowest_listing_price (float|None), or None on any failure (non-200,
    parse error, ...). language_filter, when given, is a list of names, applied
    verbatim as the API's `language` term. Callers should use
    fetch_listings_snapshot.
    """
    if not tcgplayer_product_id:
        return None
    refusals = [] if refusals is None else refusals

    url = f"https://mp-search-api.tcgplayer.com/v1/product/{tcgplayer_product_id}/listings"
    headers = {
        "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        "Accept": "application/json, text/plain, */*",
        "Content-Type": "application/json",
        "Origin": "https://www.tcgplayer.com",
    }
    if referer:
        headers["Referer"] = referer

    term_filters = {"sellerStatus": "Live", "channelId": 0, "listingType": "standard"}
    if language_filter:
        term_filters["language"] = language_filter

    payload = {
        "filters": {
            "term": term_filters,
            "range": {"quantity": {"gte": 1}},
            "exclude": {"channelExclusion": 0},
        },
        "from": 0,
        "size": 1,
        "sort": {"field": "price+shipping", "order": "asc"},
        "context": {"shippingCountry": "US"},
        # quantity must be requested explicitly — total_quantity_available
        # is derived from its histogram below. language lets the caller tell a
        # genuine language-scoped sell-out apart from a filter the API did not
        # honour (see fetch_listings_snapshot).
        "aggregations": ["listingType", "quantity", "language"],
    }

    try:
        response = session.post(url, headers=headers, json=payload, timeout=15)
        if response.status_code != 200:
            refusals.append(f"HTTP {response.status_code}")
            return None
        data = response.json()
        if not isinstance(data, dict) or "results" not in data:
            refusals.append("unexpected answer")
            return None

        results = data["results"] or []
        if not results or not isinstance(results[0], dict):
            logger.debug(f"Listings API returned no results for TCGPlayer product {tcgplayer_product_id}")
            return None
        top = results[0]

        active_listings = None
        try:
            total_results = top.get("totalResults")
            if total_results is not None:
                candidate = int(round(float(total_results)))
                if candidate >= 0:
                    active_listings = candidate
        except (TypeError, ValueError):
            active_listings = None
        if active_listings is None:
            refusals.append("no listings count in the answer")

        # total available quantity = sum over the quantity aggregation of
        # round(value) * round(count). Defensive: missing/invalid agg -> None.
        total_quantity_available = None
        aggregations = top.get("aggregations") or {}
        quantity_agg = aggregations.get("quantity")
        if isinstance(quantity_agg, list) and quantity_agg:
            total = 0
            parsed_any = False
            for entry in quantity_agg:
                if not isinstance(entry, dict):
                    continue
                try:
                    total += int(round(float(entry.get("value")))) * int(round(float(entry.get("count"))))
                    parsed_any = True
                except (TypeError, ValueError):
                    continue
            if parsed_any and total >= 0:
                total_quantity_available = total

        # Zero listings hold zero units; the quantity aggregation is simply
        # empty then, which on its own would read as "unknown".
        if active_listings == 0:
            total_quantity_available = 0

        lowest_listing_price = None
        listings = top.get("results") or []
        if listings and isinstance(listings[0], dict):
            try:
                price = float(listings[0].get("price"))
                if price > 0:
                    lowest_listing_price = price
            except (TypeError, ValueError):
                lowest_listing_price = None

        # Which languages actually have live listings, e.g. {"English": 59}.
        # Internal only — fetch_listings_snapshot strips this before returning.
        languages_present = {}
        language_agg = aggregations.get("language")
        if isinstance(language_agg, list):
            for entry in language_agg:
                if not isinstance(entry, dict):
                    continue
                name = entry.get("value")
                try:
                    count = int(round(float(entry.get("count"))))
                except (TypeError, ValueError):
                    continue
                if isinstance(name, str) and count > 0:
                    languages_present[name.strip().lower()] = count

        return {
            "active_listings": active_listings,
            "total_quantity_available": total_quantity_available,
            "lowest_listing_price": lowest_listing_price,
            "_languages_present": languages_present,
        }
    except Exception as e:
        logger.debug(f"Listings snapshot fetch failed for TCGPlayer product {tcgplayer_product_id}: {e}")
        refusals.append(type(e).__name__)
        return None


def fetch_listings_snapshot(session, tcgplayer_product_id, referer=None,
                            preferred_language=None, refusals=None):
    """
    Snapshot live listings depth for a product.

    None means the depth is unknown. When that is because a request failed or
    its answer could not be read, the reason is appended to `refusals` (a list),
    so the run can tell a blocked endpoint from a product without data.

    preferred_language scopes the snapshot to the language (or languages, as in
    English|Japanese) that the product URL pins with ?Language=..., so
    multi-language product ids don't mix markets.
    "all" is a TCGPlayer URL convention meaning "don't scope", not a language
    the API accepts — forwarding it matches zero listings, so it and any blank
    value are dropped before the request.

    A scoped request that matches nothing is ambiguous by response shape alone:
    a genuine sell-out in that language and a filter the API did not honour
    BOTH return totalResults 0 with an empty quantity aggregation (verified
    live against product 630689 with language=all vs language=Japanese). The
    unfiltered `language` aggregation resolves it, because it names every
    language that has live listings and how many:

      - our language is absent -> that language really is sold out, so the
        scoped zero is the honest answer and is kept. Falling back to the
        unfiltered counts here would report another language's inventory.
      - our language is the ONLY one present -> every live listing is already
        in it, so the unfiltered snapshot IS the scoped snapshot; use it whole.
      - our language is present alongside others -> the aggregation gives an
        exact scoped listing COUNT, but the quantity histogram and the cheapest
        price are computed across every language and cannot be attributed to
        one. Record the count and leave depth and price unknown rather than
        mixing markets.
    """
    if not tcgplayer_product_id:
        return None

    language_filter = pinned_languages(preferred_language)

    snapshot = _fetch_listings_snapshot_once(
        session, tcgplayer_product_id, referer=referer,
        language_filter=language_filter or None, refusals=refusals,
    )

    if language_filter and snapshot is not None and snapshot.get("active_listings") == 0:
        unfiltered = _fetch_listings_snapshot_once(
            session, tcgplayer_product_id, referer=referer, language_filter=None,
            refusals=refusals,
        )
        if unfiltered is None:
            # The zero could not be told apart from a filter the API ignored.
            # No snapshot today beats a made-up sell-out.
            return None

        present = unfiltered.get("_languages_present") or {}
        wanted = {name.lower() for name in language_filter}
        scoped_listings = sum(present.get(name, 0) for name in wanted)

        if scoped_listings <= 0:
            # Our language simply has no live listings. The scoped zero is
            # the honest answer; the unfiltered counts describe a market
            # this listing's buyer cannot purchase from.
            logger.debug(
                f"TCGPlayer product {tcgplayer_product_id} has no live "
                f"{language_filter!r} listings (available: "
                f"{sorted(present) or 'none'}); recording a scoped zero"
            )
        elif set(present) <= wanted:
            # Every live listing is already in our language, so the
            # unfiltered snapshot IS the scoped snapshot.
            logger.debug(
                f"Listings filter language={language_filter!r} returned 0 for "
                f"TCGPlayer product {tcgplayer_product_id} but it is the only "
                f"language present ({scoped_listings} listings); using the "
                f"unfiltered snapshot"
            )
            snapshot = unfiltered
        else:
            # Mixed languages. The aggregation gives an exact scoped listing
            # COUNT, but quantity depth and the cheapest price are computed
            # across every language and cannot be attributed — reporting them
            # would mix markets. Take the count, leave the rest unknown.
            logger.debug(
                f"Listings filter language={language_filter!r} returned 0 for "
                f"TCGPlayer product {tcgplayer_product_id}, but the catalogue "
                f"reports {scoped_listings} in it alongside "
                f"{sorted(set(present) - wanted)}; recording the scoped count "
                f"only, with depth and price unknown"
            )
            snapshot = {
                "active_listings": scoped_listings,
                "total_quantity_available": None,
                "lowest_listing_price": None,
            }

    if snapshot is not None:
        snapshot.pop("_languages_present", None)
    return snapshot


# === Logging Setup ===
logging.basicConfig(
    level=logging.INFO,
    format='%(asctime)s - %(levelname)s - %(message)s',
    datefmt='%Y-%m-%d %H:%M:%S'
)
logger = logging.getLogger(__name__)

# === Supabase Setup ===
supabase = connect(SUPABASE_URL, SUPABASE_KEY)

# === Selenium Driver Setup ===
# A page that has not finished loading after this long is abandoned (review
# F086). Without it chromedriver waits up to its W3C default of 300 s, while
# Selenium's own HTTP client gives up after 120 s and leaves chromedriver
# still navigating. Must stay well below 120 s so Selenium raises
# TimeoutException before its HTTP client times out.
PAGE_LOAD_TIMEOUT_SECONDS = 30
# For each request webdriver-manager makes for the driver. Its own client sets
# no limit, so a network that went silent stopped the run, and with the run
# lock held every later one, until somebody killed the process.
DRIVER_DOWNLOAD_TIMEOUT_SECONDS = 30


class TimedDriverClient(WDMHttpClient):
    """webdriver-manager's HTTP client, with a time limit."""

    def get(self, url, **kwargs):
        return super().get(url, **{"timeout": DRIVER_DOWNLOAD_TIMEOUT_SECONDS, **kwargs})


def create_driver():
    """
    Create a Selenium WebDriver with bot detection evasion settings.
    Returns tuple of (driver, user_data_dir) for proper cleanup.
    """
    options = Options()

    # Set Chrome binary location based on OS
    system = platform.system()
    if system == "Linux":
        options.binary_location = "/usr/bin/google-chrome"
    elif system == "Darwin":  # macOS
        # Common Chrome locations on macOS
        mac_chrome_paths = [
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            "/Applications/Chromium.app/Contents/MacOS/Chromium",
        ]
        for path in mac_chrome_paths:
            if os.path.exists(path):
                options.binary_location = path
                break
    # Windows: webdriver-manager usually handles it automatically

    # Bot detection evasion settings
    options.add_argument("--headless=new")  # Use new headless mode
    options.add_argument("--disable-blink-features=AutomationControlled")
    options.add_experimental_option("excludeSwitches", ["enable-automation"])
    options.add_experimental_option('useAutomationExtension', False)

    # Add realistic user agent
    options.add_argument("user-agent=Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36")

    # Standard options
    options.add_argument("--disable-gpu")
    if chrome_needs_no_sandbox():
        logger.warning(
            "Chrome is running WITHOUT its sandbox (running as root, or "
            "POKEFIN_CHROME_NO_SANDBOX=1). Run the scraper as an unprivileged user."
        )
        options.add_argument("--no-sandbox")
    options.add_argument("--window-size=1920,1080")
    options.add_argument("--disable-dev-shm-usage")
    options.add_argument("--no-first-run")
    options.add_argument("--no-default-browser-check")
    options.add_argument("--disable-extensions")

    # Unique user data dir for cleanup
    user_data_dir = os.path.join(tempfile.gettempdir(), f"chrome_scraper_{int(time.time())}_{os.getpid()}")
    options.add_argument(f"--user-data-dir={user_data_dir}")
    options.add_argument("--disable-background-timer-throttling")

    driver = None
    try:
        manager = ChromeDriverManager(download_manager=WDMDownloadManager(TimedDriverClient()))
        service = Service(manager.install(), env=scrubbed_browser_env())
        driver = webdriver.Chrome(service=service, options=options)
        driver.set_page_load_timeout(PAGE_LOAD_TIMEOUT_SECONDS)
        # Hide webdriver property
        driver.execute_script("Object.defineProperty(navigator, 'webdriver', {get: () => undefined})")
    except Exception:
        cleanup_driver(driver, user_data_dir)
        raise

    return driver, user_data_dir


def cleanup_driver(driver, user_data_dir):
    """Properly cleanup WebDriver and temporary directory."""
    try:
        if driver:
            driver.quit()
    except Exception as e:
        logger.warning(f"Error quitting driver: {e}")

    try:
        if user_data_dir and os.path.exists(user_data_dir):
            shutil.rmtree(user_data_dir, ignore_errors=True)
            logger.debug(f"Cleaned up temp directory: {user_data_dir}")
    except Exception as e:
        logger.warning(f"Error cleaning up temp directory: {e}")

# === Image Download and Upload Logic ===
IMAGE_MIN_BYTES = 1000
IMAGE_REQUEST_HEADERS = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36',
    'Accept': 'image/webp,image/apng,image/*,*/*;q=0.8',
    'Accept-Language': 'en-US,en;q=0.9',
    'Accept-Encoding': 'gzip, deflate',
    'DNT': '1',
    'Connection': 'keep-alive',
}


def fetch_validated_image(image_url, extra_allowed_hosts=(), session=None):
    """
    Download an image with every guard from audit findings F-1, F-2, F-3.
    Shared by the scraper and backfill_thumbnails.py (review F136). Never
    raises.

    Returns (image_bytes, fmt) with fmt in {"jpeg", "png", "webp"}, or None.

    - Scheme must be http/https. Host must pass _host_is_allowed() or match
      an entry of extra_allowed_hosts exactly (case-insensitive).
    - Every address the host resolves to must be public (_ip_is_safe).
    - allow_redirects=False, and anything but a 200 is refused.
    - A declared Content-Type must be jpeg/png/webp.
    - 8 MiB cap, enforced while streaming (Content-Length is not trusted).
    - At least IMAGE_MIN_BYTES, and the magic bytes must be jpeg/png/webp;
      the URL's extension is ignored.
    """
    try:
        parsed = urlparse(image_url)
        if parsed.scheme not in {"http", "https"}:
            logger.warning("image_url has unsupported scheme: %s", parsed.scheme)
            return None
        host = (parsed.hostname or "").lower()
        extra_hosts = {h.lower() for h in extra_allowed_hosts if h}
        if not (_host_is_allowed(host) or host in extra_hosts):
            logger.warning("image_url host not in allowlist: %s", host)
            return None
        if not _ip_is_safe(host):
            logger.warning("image_url resolves to a private/reserved address: %s", host)
            return None

        getter = session.get if session is not None else requests.get
        # Stream so we can stop reading at the cap even if Content-Length lies.
        with getter(
            image_url,
            headers=IMAGE_REQUEST_HEADERS,
            timeout=30,
            stream=True,
            allow_redirects=False,
        ) as response:
            if response.status_code != 200:
                logger.warning("Image fetch returned HTTP %s", response.status_code)
                return None

            declared_type = (response.headers.get("Content-Type") or "").split(";")[0].strip().lower()
            if declared_type and declared_type not in IMAGE_ALLOWED_MIMES:
                logger.warning("Rejecting non-image Content-Type: %s", declared_type)
                return None

            content_length = response.headers.get("Content-Length")
            if content_length and int(content_length) > IMAGE_MAX_BYTES:
                logger.warning("Image too large (Content-Length=%s)", content_length)
                return None

            buf = bytearray()
            for chunk in response.iter_content(chunk_size=64 * 1024):
                if not chunk:
                    continue
                buf.extend(chunk)
                if len(buf) > IMAGE_MAX_BYTES:
                    logger.warning(
                        "Image exceeded %d-byte cap during streaming download",
                        IMAGE_MAX_BYTES,
                    )
                    return None

        if len(buf) < IMAGE_MIN_BYTES:
            logger.warning("Image too small, likely not valid: %d bytes", len(buf))
            return None

        # Magic-number check trumps the URL-derived extension. This prevents
        # e.g. an SVG-with-script or an HTML page disguised as foo.jpg.
        fmt = _detect_image_format(bytes(buf[:32]))
        if fmt is None:
            logger.warning("Image magic bytes did not match jpeg/png/webp")
            return None
        return bytes(buf), fmt
    except Exception as e:
        logger.error("image_fetch_error err=%s", type(e).__name__)
        return None


def upload_image(image_bytes, fmt, product_id):
    """
    Store a validated picture and its thumbnail in Supabase Storage.
    Returns the public URL or None. Never raises.

    The thumbnail goes first. The regular check compares only the large
    picture, so a thumbnail that failed after it would never be tried again,
    and the lists would keep the old artwork. A picture that no thumbnail can
    be made of is stored all the same.
    """
    thumb = build_thumbnail(image_bytes)
    if thumb and not upload_thumbnail(product_id, image_bytes, thumb):
        return None
    filename = f"products/{product_id}.{'jpg' if fmt == 'jpeg' else fmt}"
    try:
        upload_response = supabase.storage.from_("product-images").upload(
            filename,
            image_bytes,
            {
                "content-type": f"image/{fmt}",
                "cache-control": IMAGE_CACHE_CONTROL_SECONDS,
                "upsert": "true",
            },
        )

        upload_success = False
        if hasattr(upload_response, 'data') and upload_response.data:
            upload_success = True
        elif hasattr(upload_response, 'path') or (hasattr(upload_response, '__dict__') and 'path' in upload_response.__dict__):
            upload_success = True
        elif isinstance(upload_response, dict) and ('path' in upload_response or 'Key' in upload_response):
            upload_success = True

        if not upload_success:
            logger.error("upload_failed status=%s", getattr(upload_response, "status_code", "unknown"))
            return None

        public_url_response = supabase.storage.from_("product-images").get_public_url(filename)
        public_url = None
        if hasattr(public_url_response, 'data') and public_url_response.data:
            public_url = public_url_response.data.get('publicUrl')
        elif hasattr(public_url_response, 'publicUrl'):
            public_url = public_url_response.publicUrl
        elif isinstance(public_url_response, dict):
            public_url = public_url_response.get('publicUrl')
        elif isinstance(public_url_response, str):
            public_url = public_url_response

        if public_url:
            logger.info("image_uploaded filename=%s", filename)
            return public_url
        logger.error("public_url_lookup_failed filename=%s", filename)
        return None
    except Exception as upload_error:
        logger.error("upload_error filename=%s err=%s", filename, type(upload_error).__name__)
        return None


# === Product pictures ===
# How often a stored picture is compared with TCGplayer's. Artwork almost never
# changes, and the check used to upload nearly every picture again every day.
PICTURE_RECHECK_INTERVAL = timedelta(days=30)
# How often a product without a stored picture is tried again: at its next daily
# visit, which can start a little less than 24 hours after the last one. (A
# product without a price is visited by every run, but its picture is not.)
PICTURE_RETRY_INTERVAL = timedelta(hours=23)


def direct_picture_url(tcgplayer_product_id):
    """TCGplayer's CDN address of a product's own picture (what its page shows)."""
    return f"https://tcgplayer-cdn.tcgplayer.com/product/{tcgplayer_product_id}_in_1000x1000.jpg"


def picture_belongs_to_product(image_url, tcgplayer_product_id):
    """
    True when a TCGplayer picture URL names this product's id.

    A product page also shows other products ("similar items"), so a picture
    is only ever taken when the file name starts with the id we asked for, as
    in /product/240411_in_1000x1000.jpg or /fit-in/437x437/240411.jpg.
    """
    if not image_url or not tcgplayer_product_id:
        return False
    parsed = urlparse(image_url)
    if parsed.scheme != "https" or not _host_is_allowed(parsed.hostname or ""):
        return False
    filename = parsed.path.rpartition("/")[2]
    return re.match(rf"{re.escape(str(tcgplayer_product_id))}(?!\d)", filename) is not None


def _is_stored_picture(image_url):
    """True when image_url points at this project's own Supabase Storage."""
    host = (urlparse(image_url).hostname or "").lower() if image_url else ""
    return bool(host) and host == (urlparse(SUPABASE_URL).hostname or "").lower()


def picture_is_due(product, now):
    """Whether this visit should look at the product's picture at all."""
    checked_at = parse_timestamp(product.get("last_image_update"))
    if checked_at is None:
        return True
    interval = (
        PICTURE_RECHECK_INTERVAL
        if _is_stored_picture(product.get("image_url"))
        else PICTURE_RETRY_INTERVAL
    )
    return checked_at < now - interval


def find_picture_on_page(driver, url, tcgplayer_product_id):
    """
    The address of the product's own picture on its TCGplayer page, or None.
    Never raises: a page that does not load costs the picture, nothing else.
    """
    try:
        driver.get(url)
    except TimeoutException:
        logger.warning(f"   Page load exceeded {PAGE_LOAD_TIMEOUT_SECONDS}s for {url}; skipping the picture")
        try:
            driver.execute_script("window.stop();")
        except Exception:
            pass
        return None
    except Exception as e:
        logger.warning(f"   Browser could not load {url} ({type(e).__name__}); skipping the picture")
        return None

    # Allow client-side rendering to hydrate before image extraction
    time.sleep(2)

    image_selectors = [
        "section[data-testid='imgProductDetailsMain'] img",
        "img[data-testid*='product-image']",
        ".image-set__grid img",
        ".image-set__main img",
        ".swiper img",
        ".lazy-image__wrapper img",
        "img[src*='tcgplayer-cdn.tcgplayer.com/product']",
    ]
    for selector in image_selectors:
        try:
            for img in driver.find_elements(By.CSS_SELECTOR, selector):
                # (width, address) of every size on offer; the largest wins.
                candidates = [(0, img.get_attribute('src'))]
                for entry in (img.get_attribute('srcset') or '').split(','):
                    address, _, width = entry.strip().rpartition(' ')
                    if address and width.endswith('w') and width[:-1].isdigit():
                        candidates.append((int(width[:-1]), address))
                own = [c for c in candidates if picture_belongs_to_product(c[1], tcgplayer_product_id)]
                if own:
                    return max(own, key=lambda c: c[0])[1]
        except Exception as e:
            logger.debug(f"Image selector '{selector}' failed: {e}")
    return None


class LazyBrowser:
    """
    Chrome, started only when a picture needs it.

    Prices, sales and listings come over plain HTTP, and so do most pictures.
    A Chrome or driver that cannot start is logged once, remembered in
    `error`, and costs only the pictures that needed it.
    """

    def __init__(self):
        self.error = None
        self._driver = None
        self._user_data_dir = None

    def get(self):
        """The running driver, or None when Chrome cannot start. Never raises."""
        if self._driver is None and self.error is None:
            try:
                self._driver, self._user_data_dir = create_driver()
            except Exception as e:
                self.error = f"{type(e).__name__}: {e}"
                logger.error(
                    "Chrome could not start; prices continue, pictures that need "
                    f"a page load are skipped this run: {self.error}"
                )
        return self._driver

    def close(self):
        if self._driver is not None or self._user_data_dir is not None:
            cleanup_driver(self._driver, self._user_data_dir)


def refresh_picture(product, tcgplayer_product_id, browser, now):
    """
    Make sure the product has its own, current picture in Storage.

    Returns the products columns to update (possibly none). A stored picture
    is only ever replaced by a different picture of the same product.
    """
    product_id = product["id"]
    current_url = product.get("image_url")
    has_stored_picture = _is_stored_picture(current_url)
    checked = {"last_image_update": now.isoformat()}

    if not tcgplayer_product_id:
        logger.warning("   No TCGplayer id in the product URL; no picture to look for")
        return checked

    source_url = direct_picture_url(tcgplayer_product_id)
    fetched = fetch_validated_image(source_url)
    if fetched is None:
        driver = browser.get()
        if driver is None:
            return {}  # not checked: try again on the next visit
        source_url = find_picture_on_page(driver, product["url"], tcgplayer_product_id)
        if source_url is None:
            logger.warning("   No picture of this product found; keeping what is stored")
            return checked
        fetched = fetch_validated_image(source_url)

    if fetched is not None:
        image_bytes, fmt = fetched
        if has_stored_picture:
            stored = fetch_validated_image(
                current_url, extra_allowed_hosts=(urlparse(SUPABASE_URL).hostname,)
            )
            if stored is not None and stored[0] == image_bytes:
                logger.info("   Picture unchanged")
                return checked
        uploaded_url = upload_image(image_bytes, fmt, product_id)
        if uploaded_url:
            logger.info(f"   Updated picture: {uploaded_url}")
            return {"image_url": uploaded_url, **checked}

    if has_stored_picture:
        logger.warning("   Picture could not be refreshed; keeping the stored one")
        return {}
    # Nothing stored yet: point at TCGplayer's own copy, and try to store it
    # again tomorrow. source_url is this product's picture on an allowlisted
    # https host in every case that reaches this line.
    logger.warning(f"   Using the TCGplayer picture address for now: {source_url}")
    return {"image_url": source_url, **checked}


# === Market data for one product ===
def fetch_product_market_data(url, session, variant=None, db_product_id=None):
    """
    Everything the price API knows about one product: the result of
    fetch_latest_market_data_from_api() plus
      - "tcgplayer_product_id": the id in the product URL, or None;
      - "sales_buckets": upsert-ready daily product_sales_history rows.
    """
    tcgplayer_product_id = extract_tcgplayer_product_id(url)
    market = fetch_latest_market_data_from_api(
        session=session,
        product_id=tcgplayer_product_id,
        referer=url,
        preferred_variant=variant,
        preferred_language=extract_preferred_language(url),
    )
    market["tcgplayer_product_id"] = tcgplayer_product_id
    market["sales_buckets"] = []
    # Sales-volume capture must never break the price pipeline.
    try:
        if market.get("daily_buckets") and db_product_id is not None:
            market["sales_buckets"] = parse_daily_sales_buckets(market["daily_buckets"], db_product_id)
    except Exception as e:
        logger.warning(f"Failed to parse daily sales buckets for {url}: {e}")
    return market

# === Helper function to parse timestamps safely ===
def parse_timestamp(timestamp_str):
    """Parse timestamp string and return timezone-aware datetime object"""
    if not timestamp_str:
        return None
    
    try:
        if timestamp_str.endswith('Z'):
            return datetime.fromisoformat(timestamp_str.replace('Z', '+00:00'))
        elif '+' in timestamp_str or timestamp_str.endswith('+00:00'):
            return datetime.fromisoformat(timestamp_str)
        else:
            return datetime.fromisoformat(timestamp_str).replace(tzinfo=timezone.utc)
    except (ValueError, TypeError):
        return None

# === Exchange rate ===
# Bank of Canada Valet API, series FXUSDCAD: the one daily USD/CAD rate the
# bank publishes for each business day (review N05; the old code parsed the
# HTML table of the "daily exchange rates" page, which breaks on any markup
# change).
BOC_VALET_FXUSDCAD_URL = "https://www.bankofcanada.ca/valet/observations/FXUSDCAD/json"
# Tighter than the exchange_rates CHECK from migration 0003 (0.5 to 5).
FX_RATE_MIN, FX_RATE_MAX = 0.5, 3.0
# The bank publishes one rate per business day, in the late afternoon Eastern.
# Four business days covers a long weekend plus a late publication; anything
# older means collection is broken.
FX_MAX_AGE_BUSINESS_DAYS = 4
# How far back each run looks for rates it does not have. Further when the newest
# stored rate is older than that.
FX_LOOKBACK_DAYS = 365


def business_days_between(earlier, later):
    """Weekdays after `earlier` up to and including `later` (0 when later <= earlier)."""
    days = 0
    current = earlier
    while current < later:
        current += timedelta(days=1)
        if current.weekday() < 5:
            days += 1
    return days


def fetch_boc_usd_cad(since, session=None):
    """
    {observation date: USD to CAD rate} from the Valet API, from `since` on.
    Raises on an HTTP error, an unexpected payload, or no usable observation.
    """
    http = session or requests
    response = http.get(BOC_VALET_FXUSDCAD_URL, params={"start_date": since.isoformat()}, timeout=10)
    response.raise_for_status()
    payload = response.json()
    observations = payload.get("observations") if isinstance(payload, dict) else None
    if not isinstance(observations, list):
        raise ValueError("Valet response has no 'observations' list")
    rates = {}
    for obs in observations:
        try:
            day = date.fromisoformat(obs["d"])
            rate = float(obs["FXUSDCAD"]["v"])
        except (KeyError, TypeError, ValueError):
            continue  # holidays and malformed entries carry no value
        if FX_RATE_MIN < rate < FX_RATE_MAX:
            rates[day] = rate
    if not rates:
        raise ValueError("Valet returned no usable FXUSDCAD observation")
    return rates


def stored_exchange_rate_days():
    """Every date that has a row in exchange_rates (the function is from migration 0051)."""
    result = supabase.rpc("get_daily_exchange_rates").execute()
    return {date.fromisoformat(day) for day, _ in result.data or []}


def newest_stored_exchange_rate_day():
    """The date of the newest stored rate, or None when it cannot be read."""
    try:
        result = (
            supabase.table("exchange_rates")
            .select("recorded_at")
            .order("recorded_at", desc=True)
            .limit(1)
            .execute()
        )
        return date.fromisoformat(str(result.data[0]["recorded_at"])[:10])
    except Exception as e:
        logger.warning(f"Could not read the newest stored exchange rate: {e}")
        return None


def _exchange_rate_is_stale(rate_day):
    """Log exchange_rate_stale at ERROR and return True when rate_day is too old."""
    if rate_day is None:
        return False
    age = business_days_between(rate_day, datetime.now(timezone.utc).date())
    if age <= FX_MAX_AGE_BUSINESS_DAYS:
        return False
    logger.error(
        f"exchange_rate_stale: the newest Bank of Canada rate is from {rate_day}, "
        f"{age} business days ago (limit {FX_MAX_AGE_BUSINESS_DAYS}). "
        "CAD prices on the site use it until a newer one arrives."
    )
    return True


class RateResult(NamedTuple):
    """
    What fetch_and_store_exchange_rate did.

    stored  a new row was written, so the site has something new to show
    stale   the newest rate is more than FX_MAX_AGE_BUSINESS_DAYS business days
            old, whether or not it was only stored now: someone has to look
    """

    stored: bool
    stale: bool


def fetch_and_store_exchange_rate():
    """
    Store every Bank of Canada USD to CAD rate that exchange_rates does not
    have yet, one row per observation date. That is the newest one on a normal
    day, and also the missed ones after the scraper was off: purchases and
    portfolio values of those days are converted at their own rate. Never
    raises; a single failed attempt is not reported as stale, because the next
    run retries.
    """
    try:
        logger.info("Fetching USD→CAD exchange rates from the Bank of Canada Valet API...")
        stored_days = stored_exchange_rate_days()
        since = datetime.now(timezone.utc).date() - timedelta(days=FX_LOOKBACK_DAYS)
        rates = fetch_boc_usd_cad(min(since, max(stored_days, default=since)))
        newest = max(rates)
        logger.info(f"USD→CAD Rate: {rates[newest]} (as of {newest})")
        missing = sorted(rates.keys() - stored_days)
        if missing:
            # One request, so that either all of them are stored or none.
            supabase.table("exchange_rates").insert([
                {"usd_to_cad": rates[day], "recorded_at": f"{day.isoformat()}T00:00:00"}
                for day in missing
            ]).execute()
            logger.info(f"Stored the exchange rate of {', '.join(map(str, missing))}.")
        else:
            logger.info(f"Exchange rate for {newest} is already stored; nothing to write.")
        return RateResult(stored=bool(missing), stale=_exchange_rate_is_stale(newest))
    except Exception as e:
        logger.error(f"Failed to fetch or store exchange rates: {e}")
        return RateResult(stored=False, stale=_exchange_rate_is_stale(newest_stored_exchange_rate_day()))


# === Main Logic ===
def start_of_utc_day(now):
    """
    00:00 UTC of the day of `now`. A product is due when its last price is older.

    The site counts one price and one listings row per UTC day, so the calendar
    day is the only limit that gives every product exactly one visit a day,
    whenever and however often cron starts the scraper: the first run of a day
    visits everything, and the later ones what is left. A limit in hours cannot.
    With 24 hours a visit slipped to a later run every day until a day was
    skipped, and with 23 a visit after 21:00 left out the whole next day.
    """
    return now.replace(hour=0, minute=0, second=0, microsecond=0)


def fetch_products_needing_update(due_before, batch_size=500):
    """
    Fetch the products to visit now, using pagination: every product without a
    price or whose price is older than due_before, plus products whose
    picture was never looked for. A picture that is merely due for its regular
    check waits for the product's next price visit; giving pictures their own
    schedule used to visit almost every product twice a day.
    """
    all_products = []
    offset = 0
    or_filter = (
        f"last_updated.is.null,usd_price.is.null,last_updated.lt.{due_before.isoformat()},"
        "and(image_url.is.null,last_image_update.is.null)"
    )

    while True:
        # Explicit order: without one, PostgREST may repeat or skip rows
        # between pages.
        response = supabase.table("products")\
            .select("id, url, usd_price, image_url, last_updated, last_image_update, variant, set_id, product_type_id")\
            .or_(or_filter)\
            .order("id")\
            .range(offset, offset + batch_size - 1)\
            .execute()

        if not response.data:
            break

        all_products.extend(response.data)
        logger.debug(f"Fetched {len(response.data)} products needing updates (total: {len(all_products)})")

        if len(response.data) < batch_size:
            break  # Last page

        offset += batch_size

    return all_products


# === Price plausibility (review F083) ===
# A scraped price at or above this is a malformed API response and is never
# written. The dearest tracked products are vintage sealed boxes; nothing
# legitimate comes near it. Must stay below PRICE_DB_MAX_USD.
PRICE_ABSOLUTE_MAX_USD = 500_000.0
# Upper bound enforced by the CHECK constraints in
# migrations/0030_price_plausibility_guard.sql. Keep the two in sync.
PRICE_DB_MAX_USD = 1_000_000.0
# A price that moved by this factor or more (up or down) against the stored
# price is held in product_price_pending and written only when the next run
# observes it again. A hard reject would lock in a previously wrong price
# forever and block real jumps on new releases and thin vintage items.
PRICE_LARGE_DELTA_RATIO = 3.0
# The confirming observation must be within this fraction of the held one.
PRICE_CONFIRM_TOLERANCE = 0.10
# A held observation older than this is stale and starts a new hold.
PRICE_PENDING_MAX_AGE = timedelta(hours=48)
# Reads of product_price_pending before a run goes on without it.
PENDING_READ_ATTEMPTS = 3


def evaluate_scraped_price(new_price, current_price, pending, now):
    """
    Decide what to do with a freshly scraped price. Pure function.

    new_price      float from the API (already known to be not None)
    current_price  products.usd_price before this run, or None
    pending        None, or {"usd_price": float, "observed_at": aware datetime}
                   holding this product's unconfirmed observation from an
                   earlier run
    now            aware datetime of this observation

    Returns one of:
      "reject"   impossible value (non-finite, <= 0, or >= PRICE_ABSOLUTE_MAX_USD)
      "accept"   ordinary move, or no stored price to compare with
      "confirm"  large move that matches the held observation: write it
      "hold"     large move seen for the first time: do not write, hold it
    """
    if not math.isfinite(new_price) or new_price <= 0 or new_price >= PRICE_ABSOLUTE_MAX_USD:
        return "reject"
    if current_price is None or current_price <= 0:
        return "accept"
    ratio = new_price / current_price
    if (1.0 / PRICE_LARGE_DELTA_RATIO) < ratio < PRICE_LARGE_DELTA_RATIO:
        return "accept"
    if pending:
        held = pending.get("usd_price")
        observed_at = pending.get("observed_at")
        if (
            held
            and observed_at is not None
            and observed_at < now
            and now - observed_at <= PRICE_PENDING_MAX_AGE
            and abs(new_price - held) <= PRICE_CONFIRM_TOLERANCE * held
        ):
            return "confirm"
    return "hold"


def load_pending_prices():
    """
    Read every held observation from product_price_pending.

    Returns {product_id: {"usd_price": float, "observed_at": datetime}}, or
    None when the table does not exist (migration 0030 is not applied yet).
    None makes update_prices accept large moves unconfirmed, which is the
    behaviour before this guard existed, and logs an ERROR. Any other failure
    is retried, and then reads as "nothing held": a large move is held again
    instead of written, and the next run confirms it.
    The table only ever holds a handful of rows, so one request is enough.
    """
    for attempt in range(1, PENDING_READ_ATTEMPTS + 1):
        try:
            response = supabase.table("product_price_pending")\
                .select("product_id, usd_price, observed_at")\
                .execute()
            break
        except Exception as e:
            if _is_missing_table_error(e):
                logger.error(
                    "product_price_pending does not exist (has "
                    "migrations/0030_price_plausibility_guard.sql been applied?); "
                    f"large price moves will be accepted unconfirmed this run: {e}"
                )
                return None
            if attempt == PENDING_READ_ATTEMPTS:
                logger.error(
                    f"product_price_pending could not be read; every large price "
                    f"move waits for the next run: {e}"
                )
                return {}
            time.sleep(API_RETRY_DELAY_SECONDS)

    pending = {}
    for row in response.data or []:
        product_id = row.get("product_id")
        price = row.get("usd_price")
        observed_at = parse_timestamp(row.get("observed_at"))
        if product_id is None or price is None or observed_at is None:
            continue
        pending[product_id] = {"usd_price": float(price), "observed_at": observed_at}
    return pending


def save_pending_price(product_id, price, now):
    """Upsert this product's held observation. Never raises."""
    try:
        supabase.table("product_price_pending").upsert(
            {"product_id": product_id, "usd_price": price, "observed_at": now.isoformat()},
            on_conflict="product_id",
        ).execute()
        return True
    except Exception as e:
        logger.error(f"   Could not hold pending price for product {product_id}: {e}")
        return False


def clear_pending_price(product_id):
    """Delete this product's held observation. Never raises."""
    try:
        supabase.table("product_price_pending").delete().eq("product_id", product_id).execute()
        return True
    except Exception as e:
        logger.warning(f"   Could not clear pending price for product {product_id}: {e}")
        return False


# Sales and listings rows are flushed at least this often (review F084).
HISTORY_FLUSH_EVERY = 25
# And at most this many in one request, however many an outage has piled up.
HISTORY_BATCH_ROWS = 500

# A run is judged as a whole only from this many products on that had a recent
# price. Most runs of a day visit just the few products that never have one.
MIN_PRODUCTS_TO_JUDGE = 10


def _missing(what, recent, collected):
    """
    ["no <what> for ..."] when half or more of the products in `recent` are not
    in `collected`, else []. One product without data is normal; half of them
    at once means that TCGplayer changed its answer.
    """
    missing = len(recent - collected)
    if len(recent) < MIN_PRODUCTS_TO_JUDGE or missing * 2 < len(recent):
        return []
    return [f"no {what} for {missing} of {len(recent)} products that had a recent price"]


class HistoryWriter:
    """Buffers daily sales and listings rows, and counts what was written."""

    def __init__(self):
        self._sales = {}  # keyed: an upsert fails if one batch repeats a key
        self._listings = []
        self.sales_written = self.sales_failed = 0
        self.listings_written = self.listings_failed = 0
        self.listings_refused = 0  # snapshots TCGplayer did not answer
        self.with_sales = set()  # ids of products with a known sales count
        self.with_listings = set()  # ids of products with at least one listing

    @property
    def rows_written(self):
        return self.sales_written + self.listings_written

    def add_sales(self, rows):
        for row in rows:
            if row.get("quantity_sold") is not None:
                self.with_sales.add(row.get("product_id"))
            key = (row.get("product_id"), row.get("bucket_date"), row.get("granularity"))
            self._sales.setdefault(key, row)

    def add_listing(self, row):
        if row.get("active_listings"):
            self.with_listings.add(row.get("product_id"))
        self._listings.append(row)

    def problems(self, recent=frozenset()):
        """
        What to report when half or more of the sales rows or listings
        snapshots were lost, or never came for the products in `recent` (ids):
        without it the site slowly turns to "--" while every run looks fine.
        """
        found = []
        sales = self.sales_written + self.sales_failed
        if self.sales_failed and self.sales_failed * 2 >= sales:
            found.append(f"{self.sales_failed} of {sales} sales rows could not be stored")
        else:
            found += _missing("sales figures", recent, self.with_sales)
        lost = self.listings_failed + self.listings_refused
        listings = self.listings_written + lost
        if lost and lost * 2 >= listings:
            found.append(
                f"{lost} of {listings} listings snapshots were lost "
                f"({self.listings_refused} refused by TCGplayer, {self.listings_failed} not stored)"
            )
        else:
            found += _missing("listings", recent, self.with_listings)
        return found

    def flush(self, at_least=1):
        """
        Write each buffer that holds at_least rows. Never raises.

        Rows leave their buffer only once they are dealt with. After a failure
        that passes, or a stop in the middle of the request, they are still
        there for the next flush; the upserts make sending them twice harmless.
        """
        try:
            while len(self._sales) >= at_least:
                keys = list(self._sales)[:HISTORY_BATCH_ROWS]
                ok, failed = _flush_sales_history_batch([self._sales[key] for key in keys])
                for key in keys:
                    del self._sales[key]
                self.sales_written += ok
                self.sales_failed += failed
            while len(self._listings) >= at_least:
                batch = self._listings[:HISTORY_BATCH_ROWS]
                ok, failed = _flush_listings_history_batch(batch)
                self._listings = self._listings[len(batch):]
                self.listings_written += ok
                self.listings_failed += failed
        except Exception as e:
            logger.warning(
                f"The database did not store {len(self._sales)} sales rows and {len(self._listings)} "
                f"listings snapshots; they are kept for the next try: {e}"
            )

    def close(self, tries=2):
        """The last flush of a run. What it cannot write counts as failed. Never raises."""
        for attempt in range(tries):
            if attempt and (self._sales or self._listings):
                time.sleep(API_RETRY_DELAY_SECONDS)
            self.flush()
        self.sales_failed += len(self._sales)
        self.listings_failed += len(self._listings)
        self._sales, self._listings = {}, []


class PriceRunError(RuntimeError):
    """
    update_prices went through but collected too little to call it a success.
    updated_count products were still written.
    """

    def __init__(self, message, updated_count=0):
        super().__init__(message)
        self.updated_count = updated_count


# After this many products in a row were refused, the run stops: TCGplayer is
# blocking or down, and the products stay due for the next run.
MAX_CONSECUTIVE_REFUSALS = 10
# The same for products in a row that the database did not store, with a pause
# after each: a short outage passes within these 200 seconds, and the run goes on.
MAX_CONSECUTIVE_WRITE_FAILURES = 10
WRITE_FAILURE_PAUSE_SECONDS = 20


def _update_product_row(product_id, columns):
    """Update one products row, with one retry. Returns True when it was written."""
    for attempt in (1, 2):
        try:
            supabase.table("products").update(columns).eq("id", product_id).execute()
            return True
        except Exception as e:
            logger.error(f"   Database update failed for product {product_id} (attempt {attempt} of 2): {e}")
            if attempt == 1:
                time.sleep(1)
    return False


def _record_price(product, price, pending_prices, now):
    """
    Store a recent price: history row first, then the products row.

    Returns "priced", "held", "rejected" or "write_failed". Only "priced"
    moves usd_price and last_updated; every other outcome leaves the product
    due, so the next run looks again.
    """
    product_id = product["id"]
    current_price = product.get("usd_price")
    decision = evaluate_scraped_price(
        price, current_price, (pending_prices or {}).get(product_id), now
    )

    if decision == "hold" and pending_prices is None:
        logger.error(
            f"   Large price move {current_price} -> {price} accepted "
            f"UNCONFIRMED: product_price_pending does not exist"
        )
        decision = "accept"

    if decision == "reject":
        logger.warning(
            f"   Rejected implausible price {price!r} for product {product_id} "
            f"(cap ${PRICE_ABSOLUTE_MAX_USD:,.0f}); keeping {current_price}"
        )
        return "rejected"

    if decision == "hold":
        logger.warning(
            f"   Price for product {product_id} moved {current_price} -> {price} "
            f"({PRICE_LARGE_DELTA_RATIO:g}x or more); holding it until the next "
            f"run confirms it. Stored price unchanged."
        )
        if not save_pending_price(product_id, price, now):
            return "write_failed"
        pending_prices[product_id] = {"usd_price": price, "observed_at": now}
        return "held"

    # "accept" or "confirm". get_market_product_summaries withholds any price
    # that disagrees with its latest history row, so the history row goes
    # first and the products row follows at once.
    if not _record_price_history(product_id, price, now):
        logger.error(
            f"   Price history insert failed; leaving usd_price unchanged for product {product_id}"
        )
        return "write_failed"
    if not _update_product_row(product_id, {"usd_price": price, "last_updated": now.isoformat()}):
        return "write_failed"
    if decision == "confirm":
        logger.warning(f"   Confirmed large price move for product {product_id}: {current_price} -> {price}")
    logger.info(f"   Updated price: ${price:.2f}")
    if pending_prices and product_id in pending_prices:
        clear_pending_price(product_id)
        pending_prices.pop(product_id, None)
    return "priced"


def _capture_listings(product, tcgplayer_product_id, session, history, now):
    """Buffer today's listings-depth snapshot. Never raises."""
    try:
        # Extra politeness delay before hitting the listings endpoint
        time.sleep(0.5 + random.uniform(0, 0.5))
        refusals = []
        snapshot = fetch_listings_snapshot(
            session, tcgplayer_product_id, referer=product["url"],
            preferred_language=extract_preferred_language(product["url"]),
            refusals=refusals,
        )
        if refusals:
            history.listings_refused += 1
            logger.warning(f"   TCGplayer did not answer the listings request ({refusals[-1]})")
            return
        if snapshot is None:
            logger.info("   TCGplayer's answer has no listings data for this product")
            return
        history.add_listing({
            "product_id": product["id"],
            "snapshot_date": now.date().isoformat(),
            "active_listings": snapshot.get("active_listings"),
            "total_quantity_available": snapshot.get("total_quantity_available"),
            "lowest_listing_price": snapshot.get("lowest_listing_price"),
        })
        logger.info(f"   Captured listings snapshot ({snapshot.get('active_listings')} active listings)")
    except Exception as e:
        logger.warning(f"   Listings snapshot capture failed for product {product['id']}: {e}")


def _visit_price(product, session, pending_prices, history, now):
    """
    Collect one product's price, daily sales and listings.

    Returns the outcome: "priced", "held", "rejected", "write_failed",
    "stale", "none" or "refused".
    """
    product_id = product["id"]
    market = fetch_product_market_data(
        product["url"], session, variant=product.get("variant"), db_product_id=product_id
    )

    outcome = market.get("status") or ("ok" if market.get("price") is not None else "none")
    if outcome == "ok":
        outcome = _record_price(product, market["price"], pending_prices, now)
    elif outcome == "stale":
        logger.warning(
            f"   No recent price: TCGplayer's newest is from {market.get('price_date')}, more than "
            f"{PRICE_STALENESS_TOLERANCE_DAYS} days ago. Nothing recorded."
        )
    elif outcome == "refused":
        logger.warning(
            f"   TCGplayer did not answer ({market.get('reason')}). Nothing recorded; the next run retries."
        )
    elif not market.get("tcgplayer_product_id"):
        logger.warning(f"   No TCGplayer id in the product URL {product['url']!r}; cannot price it")
    else:
        logger.info("   TCGplayer reports no price for this product")

    sales_rows = market.get("sales_buckets") or []
    if sales_rows:
        history.add_sales(sales_rows)
        logger.info(f"   Captured {len(sales_rows)} daily sales-volume rows")
    elif market.get("no_sales_last_month"):
        history.with_sales.add(product_id)
        added, failed = _store_zero_sales_days(product_id, now.date())
        history.sales_written += added
        history.sales_failed += failed

    if market.get("tcgplayer_product_id"):
        _capture_listings(product, market["tcgplayer_product_id"], session, history, now)
    return outcome


def oldest_recent_price():
    """
    From when on a product's price counts as recent: 14 days before the price
    that a quarter of the products are not newer than. Few products stop selling,
    so that price is from the last day, unless TCGplayer went silent for many of
    them. Then it stays where they stopped, and they keep counting. Measured from
    today, or from the newest price of all, the runs would pass as good again
    after two weeks, just when the site stops showing those prices.
    """
    reference = None
    try:
        rows = (
            supabase.table("products").select("last_updated").gt("usd_price", 0)
            .order("last_updated").execute().data
        )
        reference = parse_timestamp(rows[(len(rows) - 1) // 4]["last_updated"]) if rows else None
    except Exception as e:
        logger.warning(f"Could not read when the prices were last stored: {e}")
    return (reference or datetime.now(timezone.utc)) - timedelta(days=PRICE_STALENESS_TOLERANCE_DAYS)


def update_prices(history=None):
    """
    Main function to update product prices and images.

    Returns the number of products whose row was updated. Raises PriceRunError
    when TCGplayer or a failing database stopped the run partway, when half or
    more of the products visited, their sales rows or their listings could not
    be collected or stored, when half or more of the products that had a recent
    price came back without a price, sales or listings, or when Chrome was
    needed and could not start.
    Pass a HistoryWriter to learn how many sales and listings rows were written,
    whichever way the run ends.
    """
    history = history or HistoryWriter()

    global _volume_tables_missing
    _volume_tables_missing = False  # python main.py runs for weeks: each run asks again

    due_before = start_of_utc_day(datetime.now(timezone.utc))

    # Get products that need updates using pagination
    products_to_update = fetch_products_needing_update(due_before)

    if not products_to_update:
        logger.info("No products requiring updates (within time windows).")
        return 0

    logger.info(f"Found {len(products_to_update)} products to update")

    # Group products by type for logging
    products_by_type = {}
    for product in products_to_update:
        key = f"Set:{product['set_id']}-Type:{product['product_type_id']}"
        if product.get('variant'):
            key += f"-Variant:{product['variant']}"
        if key not in products_by_type:
            products_by_type[key] = 0
        products_by_type[key] += 1

    logger.info("Products to update by type:")
    for key, count in products_by_type.items():
        logger.info(f"   - {key}: {count} products")

    # Held large-move observations from earlier runs. None means the table does
    # not exist yet and large moves are accepted unconfirmed.
    pending_prices = load_pending_prices()

    api_session = requests.Session()
    browser = LazyBrowser()
    outcomes = Counter()  # one entry per price visit
    recent_since = oldest_recent_price()
    recent, priced, failed = set(), set(), set()  # product ids
    not_recent = []
    updated_count = 0
    refused_in_a_row = unstored_in_a_row = 0
    problems = []

    try:
        for idx, product in enumerate(products_to_update, 1):
            product_id = product["id"]
            variant_info = f" (Variant: {product['variant']})" if product.get("variant") else ""
            logger.info(f"[{idx}/{len(products_to_update)}] Scraping product ID {product_id}{variant_info}...")

            updated = False
            outcome = None
            try:
                now = datetime.now(timezone.utc)

                last_updated_dt = parse_timestamp(product.get("last_updated"))
                price_due = (
                    product.get("usd_price") is None
                    or last_updated_dt is None
                    or last_updated_dt < due_before
                )
                if price_due:
                    if product.get("usd_price") is not None and last_updated_dt and last_updated_dt >= recent_since:
                        recent.add(product_id)
                    outcome = _visit_price(product, api_session, pending_prices, history, now)
                    outcomes[outcome] += 1
                    if outcome == "priced":
                        priced.add(product_id)
                    elif outcome in ("refused", "write_failed"):
                        failed.add(product_id)
                    updated = outcome == "priced"
                    if outcome in ("stale", "none"):
                        not_recent.append(product_id)
                    refused_in_a_row = refused_in_a_row + 1 if outcome == "refused" else 0
                    if outcome == "write_failed":
                        unstored_in_a_row += 1
                    elif outcome in ("priced", "held"):  # the others write no price
                        unstored_in_a_row = 0

                if outcome != "write_failed" and picture_is_due(product, now):
                    columns = refresh_picture(
                        product, extract_tcgplayer_product_id(product["url"]), browser, now
                    )
                    if columns and _update_product_row(product_id, columns):
                        updated = updated or "image_url" in columns
            except Exception as e:
                # One product must not cost the others their price.
                outcomes["failed"] += 1
                failed.add(product_id)
                logger.error(f"   Visit failed for product {product_id}: {type(e).__name__}: {e}")

            updated_count += updated
            if outcome != "write_failed":
                history.flush(at_least=HISTORY_FLUSH_EVERY)

            if refused_in_a_row >= MAX_CONSECUTIVE_REFUSALS:
                logger.error(
                    f"TCGplayer refused {refused_in_a_row} products in a row; stopping this run. "
                    f"The remaining products stay due."
                )
                # A problem whatever the share of refusals: the products never
                # visited do not show up in the outcomes.
                problems.append(
                    f"TCGplayer blocked the run: {refused_in_a_row} refusals in a row, "
                    f"{len(products_to_update) - idx} of {len(products_to_update)} products not visited"
                )
                break

            if unstored_in_a_row >= MAX_CONSECUTIVE_WRITE_FAILURES:
                logger.error(
                    f"The database did not store {unstored_in_a_row} products in a row; stopping this run. "
                    f"They and the remaining products stay due."
                )
                problems.append(
                    f"the database is failing: {unstored_in_a_row} products in a row not stored, "
                    f"{len(products_to_update) - idx} of {len(products_to_update)} products not visited"
                )
                break

            # A polite delay between requests, or time for the database to recover.
            time.sleep(WRITE_FAILURE_PAUSE_SECONDS if outcome == "write_failed" else 1)

    finally:
        # Runs on every exit path: normal completion, an exception, Ctrl-C
        # and SIGTERM (see install_stop_handlers).
        history.close(tries=1 if unstored_in_a_row >= MAX_CONSECUTIVE_WRITE_FAILURES else 2)
        browser.close()
        try:
            api_session.close()
        except Exception:
            pass

    logger.info(f"Done! {updated_count} products updated out of {len(products_to_update)} due.")
    logger.info(
        f"Prices held for confirmation: {outcomes['held']}; "
        f"rejected as implausible: {outcomes['rejected']}; "
        f"refused by TCGplayer: {outcomes['refused']}; "
        f"not stored: {outcomes['write_failed'] + outcomes['failed']}"
    )
    if not_recent:
        logger.info(
            f"No price from the last {PRICE_STALENESS_TOLERANCE_DAYS} days for "
            f"{len(not_recent)} product(s): {', '.join(map(str, not_recent))}"
        )
    logger.info(
        f"Sales history rows written: {history.sales_written} (failed: {history.sales_failed}); "
        f"listings snapshots written: {history.listings_written} (failed: {history.listings_failed}, "
        f"refused by TCGplayer: {history.listings_refused})"
    )

    visits = sum(outcomes.values())
    failures = outcomes["refused"] + outcomes["write_failed"] + outcomes["failed"]
    if failures and failures * 2 >= visits:
        problems.append(f"{failures} of {visits} products could not be collected or stored")
    else:
        problems.extend(_missing("new price", recent, priced))
    problems.extend(history.problems(recent - failed))
    if browser.error:
        problems.append(f"Chrome could not start ({browser.error})")
    if problems:
        raise PriceRunError("; ".join(problems), updated_count)
    return updated_count


def _record_price_history(product_id, price, now):
    """
    Make the product_price_history row of the day of `now` carry `price`. It is
    dated like products.last_updated, not by the database: a visit in the last
    seconds of a day would otherwise leave that day without a price.

    Inserts a row, or, when today's row already exists (the one-row-per-day
    index from migration 0003 rejects the insert), moves that row to `price`.
    The second case is a same-day retry after an earlier run wrote history but
    failed to update products; without it, the retry could never bring the
    two back into agreement until the next day.

    Returns True when today's row holds `price`, False otherwise.
    """
    entry = {"product_id": product_id, "usd_price": price, "recorded_at": now.isoformat()}
    try:
        supabase.table("product_price_history").insert(entry).execute()
        return True
    except Exception as e:
        insert_error = e

    try:
        today_start = start_of_utc_day(now).replace(tzinfo=None).isoformat()
        existing = (
            supabase.table("product_price_history")
            .select("id")
            .eq("product_id", product_id)
            .gte("recorded_at", today_start)
            .order("recorded_at", desc=True)
            .limit(1)
            .execute()
        )
        if existing.data:
            supabase.table("product_price_history").update(
                {"usd_price": price}
            ).eq("id", existing.data[0]["id"]).execute()
            logger.info(f"   Reconciled today's price history row for product {product_id}")
            return True
    except Exception as e:
        logger.error(f"Price history reconcile failed for product {product_id}: {e}")
        return False

    logger.error(f"Price history insert failed for product {product_id}: {insert_error}")
    return False


# Set once a flush hits a missing-table error (migration 0015 not yet applied)
# so later volume flushes in the same run skip doomed network calls. Both
# volume tables come from the same migration, so one flag covers both.
_volume_tables_missing = False


def _is_missing_table_error(exc):
    """
    True when the exception says the table does not exist: 42P01 from Postgres,
    or PGRST205 when PostgREST does not have it in its schema cache.
    """
    text = str(exc)
    return "42P01" in text or "PGRST205" in text or "does not exist" in text.lower()


def _flush_sales_history_batch(batch):
    """
    Upsert a batch of daily sales-volume entries (idempotent on
    (product_id, bucket_date, granularity)).
    Returns tuple of (success_count, failed_count). Raises only when the
    database failed for a passing reason (a time-out, a 5xx): asking for each
    row by itself would then only wait as many times, so the caller keeps the
    batch for later.
    """
    global _volume_tables_missing

    if not batch:
        return 0, 0
    if _volume_tables_missing:
        return 0, len(batch)

    success_count = 0
    failed_count = 0

    try:
        supabase.table("product_sales_history").upsert(
            batch, on_conflict="product_id,bucket_date,granularity"
        ).execute()
        success_count = len(batch)
        logger.debug(f"Batch upserted {len(batch)} sales history records")
    except Exception as e:
        if _is_missing_table_error(e):
            _volume_tables_missing = True
            logger.warning(
                f"product_sales_history table missing — apply migration "
                f"0015_product_sales_and_listings_history.sql; skipping "
                f"volume writes for the rest of this run: {e}"
            )
            return 0, len(batch)
        if is_passing_failure(e):
            raise
        logger.warning(
            f"Batch sales history upsert failed (has migration "
            f"0015_product_sales_and_listings_history.sql been applied?): {e}"
        )
        # Fall back to individual upserts
        for entry in batch:
            try:
                supabase.table("product_sales_history").upsert(
                    entry, on_conflict="product_id,bucket_date,granularity"
                ).execute()
                success_count += 1
            except Exception as inner_e:
                if is_passing_failure(inner_e):
                    raise
                logger.error(f"Individual sales history upsert failed for product {entry.get('product_id')}: {inner_e}")
                failed_count += 1

    return success_count, failed_count


def _flush_listings_history_batch(batch):
    """
    Upsert a batch of listings-depth snapshots (idempotent on
    (product_id, snapshot_date)).
    Returns tuple of (success_count, failed_count). Raises only when the
    database failed for a passing reason (a time-out, a 5xx): asking for each
    row by itself would then only wait as many times, so the caller keeps the
    batch for later.
    """
    global _volume_tables_missing

    if not batch:
        return 0, 0
    if _volume_tables_missing:
        return 0, len(batch)

    success_count = 0
    failed_count = 0

    try:
        supabase.table("product_listings_history").upsert(
            batch, on_conflict="product_id,snapshot_date"
        ).execute()
        success_count = len(batch)
        logger.debug(f"Batch upserted {len(batch)} listings history records")
    except Exception as e:
        if _is_missing_table_error(e):
            _volume_tables_missing = True
            logger.warning(
                f"product_listings_history table missing — apply migration "
                f"0015_product_sales_and_listings_history.sql; skipping "
                f"volume writes for the rest of this run: {e}"
            )
            return 0, len(batch)
        if is_passing_failure(e):
            raise
        logger.warning(
            f"Batch listings history upsert failed (has migration "
            f"0015_product_sales_and_listings_history.sql been applied?): {e}"
        )
        # Fall back to individual upserts
        for entry in batch:
            try:
                supabase.table("product_listings_history").upsert(
                    entry, on_conflict="product_id,snapshot_date"
                ).execute()
                success_count += 1
            except Exception as inner_e:
                if is_passing_failure(inner_e):
                    raise
                logger.error(f"Individual listings history upsert failed for product {entry.get('product_id')}: {inner_e}")
                failed_count += 1

    return success_count, failed_count


def _store_zero_sales_days(product_id, today):
    """
    Record "nothing sold" for each complete day of the last 30 that has no row
    yet. Days already stored are left alone, so a real sale is never replaced
    by a zero. Returns tuple of (added_count, failed_count). Never raises.
    """
    global _volume_tables_missing
    rows = zero_sales_rows(product_id, today)
    if _volume_tables_missing:
        return 0, len(rows)
    try:
        response = supabase.table("product_sales_history").upsert(
            rows,
            on_conflict="product_id,bucket_date,granularity",
            ignore_duplicates=True,
        ).execute()
        added = len(response.data or [])
        logger.info(f"   No sales in the last {SALES_WINDOW_DAYS} days; {added} zero days recorded")
        return added, 0
    except Exception as e:
        _volume_tables_missing = _is_missing_table_error(e)
        logger.warning(f"   Could not record zero sales for product {product_id}: {e}")
        return 0, len(rows)


def run_jobs_once():
    """
    One scraper run: exchange rate, prices, then tell the website to refresh
    its caches when the run wrote something.

    Never raises. Returns True when the run did its job, False when someone
    should look at the log; main turns False into exit code 1.
    """
    ok = True

    rate_stored = False
    try:
        rate = fetch_and_store_exchange_rate()
        rate_stored = rate.stored
        ok = not rate.stale
    except Exception as e:
        logger.error(f"fetch_and_store_exchange_rate failed: {e}")
        ok = False

    prices_ok = False
    updated_count = 0
    history = HistoryWriter()
    try:
        updated_count = update_prices(history) or 0
        prices_ok = True
    except PriceRunError as e:
        # The run went through, so what it did write is worth showing.
        logger.error(f"update_prices finished with problems: {e}")
        updated_count = e.updated_count
        prices_ok = True
        ok = False
    except (SystemExit, KeyboardInterrupt):
        if rate_stored or history.rows_written:
            _refresh_site_after_stop()
        raise
    except Exception as e:
        logger.error(f"update_prices failed: {e}")
        ok = False

    if should_revalidate_site(rate_stored=rate_stored, prices_ok=prices_ok,
                              updated_count=updated_count, history_rows=history.rows_written):
        try:
            if trigger_site_revalidation() == REFUSED:
                ok = False
        except Exception as e:  # trigger_site_revalidation never raises; belt and braces
            logger.warning(f"Site revalidation failed: {e}")
    else:
        logger.info("Site revalidation not needed: this run wrote nothing new (or update_prices failed).")

    return ok


def _refresh_site_after_stop():
    """Show what a stopped run has stored. Another Ctrl-C ends the call at once."""
    logger.info("The run was stopped; telling the website about what it stored.")
    try:
        # Signals are still ignored here. The copy of the first Ctrl-C that
        # `timeout` passes on (see _stop_run) must not count as a second one.
        time.sleep(0.5)
        signal.signal(signal.SIGINT, _end_refresh)
        trigger_site_revalidation()
    except KeyboardInterrupt:
        logger.warning("The refresh of the website was cut off; the next run repeats it.")


def _end_refresh(signum, frame):
    signal.signal(signal.SIGINT, signal.SIG_IGN)  # this one comes twice as well
    raise KeyboardInterrupt


def _stop_run(signum, frame):
    # A second signal must not cut off the clean-up that the first one started.
    # Ctrl-C under run_scraper.sh always comes twice: from the terminal, and
    # from `timeout`, which passes on its own copy.
    signal.signal(signal.SIGINT, signal.SIG_IGN)
    signal.signal(signal.SIGTERM, signal.SIG_IGN)
    raise KeyboardInterrupt if signum == signal.SIGINT else SystemExit(128 + signum)


def install_stop_handlers():
    """
    Turn SIGTERM (cron or systemd stop, `timeout`, `kill`) into SystemExit so
    update_prices' finally block flushes buffered history rows and closes
    Chrome (review F084). Python's default SIGTERM action ends the process
    without running finally blocks. Ctrl-C stays a KeyboardInterrupt.
    """
    signal.signal(signal.SIGTERM, _stop_run)
    if signal.getsignal(signal.SIGINT) is not signal.SIG_IGN:  # ignored: started with & by a script
        signal.signal(signal.SIGINT, _stop_run)


# === Run Script ===
if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser(description="TCGPlayer Price Scraper")
    parser.add_argument(
        "--run-now",
        action="store_true",
        help="Run immediately and exit (for local testing)"
    )
    parser.add_argument(
        "--debug",
        action="store_true",
        help="Enable debug logging"
    )
    args = parser.parse_args()
    install_stop_handlers()

    # Set logging level based on debug flag (only affects this module's logger)
    if args.debug:
        logger.setLevel(logging.DEBUG)

    if args.run_now:
        # Run immediately for local testing
        logger.info("Running immediately (--run-now flag detected)...")
        logger.info(f"Current UTC time: {datetime.now(timezone.utc).isoformat()}")

        if not run_jobs_once():
            logger.error("Immediate run finished with errors, see the ERROR lines above. Exiting with status 1.")
            sys.exit(1)

        logger.info("Immediate run complete. Exiting.")
    else:
        # Scheduled mode for server
        def seconds_until_next_utc_interval(interval_hours=4):
            now = datetime.now(timezone.utc)
            next_hour = ((now.hour // interval_hours) + 1) * interval_hours
            if next_hour >= 24:
                next_time = (now + timedelta(days=1)).replace(hour=0, minute=0, second=0, microsecond=0)
            else:
                next_time = now.replace(hour=next_hour, minute=0, second=0, microsecond=0)
            return (next_time - now).total_seconds()

        interval_hours = 4
        logger.info(f"Scheduled to run every {interval_hours} hours at UTC boundaries (e.g. 00:00, 04:00, ...).")
        try:
            while True:
                wait_secs = seconds_until_next_utc_interval(interval_hours)
                hrs = wait_secs / 3600.0
                logger.info(f"Next run in {hrs:.2f} hours ({int(wait_secs)} seconds).")
                time.sleep(wait_secs)

                logger.info(f"Running scheduled jobs at UTC {datetime.now(timezone.utc).isoformat()} ...")
                run_jobs_once()

                time.sleep(1)
        except KeyboardInterrupt:
            logger.info("Exiting scheduled runner.")