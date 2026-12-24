"""
Tell the website that the scraper has written new data.

The Next.js app caches every market read (frontend/app/lib/serverMarketData.ts)
and serves the public pages from ISR. After a run that changed something,
main.py calls trigger_site_revalidation(), which POSTs to the app's
/api/revalidate route; the site then refreshes each page on its next visit
instead of waiting for the daily backstop.

Configuration (environment; run_scraper.sh sources ~/.config/pokefin/env):
  REVALIDATE_URL     https://<canonical host>/api/revalidate
  REVALIDATE_SECRET  same value as the REVALIDATE_SECRET env var in Vercel

With either unset, revalidation is skipped (local development). Every failure
is logged and swallowed: the scrape itself already succeeded, and the site
catches up at the daily backstop.
"""

import logging
import os
from urllib.parse import urlparse

import requests

logger = logging.getLogger(__name__)

REVALIDATE_TIMEOUT_SECONDS = 15
SECRET_HEADER = "x-revalidate-secret"
_LOCAL_HOSTS = {"localhost", "127.0.0.1"}


def should_revalidate_site(rate_stored: bool, prices_ok: bool, updated_count: int,
                           history_rows: int = 0) -> bool:
    """
    True when update_prices finished and the run wrote something the site shows:
    a rate, a price or picture, or sales and listings rows (which a product
    without a recent price gets too).
    """
    if not prices_ok:
        return False
    return bool(rate_stored) or updated_count > 0 or history_rows > 0


def _url_is_acceptable(url: str) -> bool:
    parsed = urlparse(url)
    if parsed.scheme == "https" and parsed.hostname:
        return True
    # Plain http only to this machine, for testing against `pnpm dev`.
    return parsed.scheme == "http" and parsed.hostname in _LOCAL_HOSTS


def trigger_site_revalidation(session=None) -> bool:
    """POST to REVALIDATE_URL. Returns True on HTTP 200. Never raises."""
    try:
        url = os.environ.get("REVALIDATE_URL", "").strip()
        secret = os.environ.get("REVALIDATE_SECRET", "").strip()
        if not url or not secret:
            logger.info("Site revalidation skipped: REVALIDATE_URL or REVALIDATE_SECRET is not set.")
            return False
        if not _url_is_acceptable(url):
            logger.warning("Site revalidation skipped: REVALIDATE_URL must be an https URL.")
            return False

        http = session or requests
        response = http.post(
            url,
            headers={SECRET_HEADER: secret},
            timeout=REVALIDATE_TIMEOUT_SECONDS,
            # Never forward the secret to a redirect target.
            allow_redirects=False,
        )
        if 300 <= response.status_code < 400:
            logger.warning(
                f"Site revalidation got HTTP {response.status_code} "
                f"(redirect to {response.headers.get('location')}); "
                "set REVALIDATE_URL to the final https URL."
            )
            return False
        if response.status_code != 200:
            logger.warning(f"Site revalidation failed: HTTP {response.status_code}")
            return False

        logger.info("Site caches revalidated.")
        return True
    except Exception as e:  # noqa: BLE001 - a failed hook must never fail the run
        logger.warning(f"Site revalidation request failed: {type(e).__name__}: {e}")
        return False
