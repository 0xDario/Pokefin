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

With either unset, revalidation is skipped (local development). No failure
raises. One that passes (a time-out, a 429, a 5xx) is a warning, because the
next run repairs it. A refusal that every later run would get too (a redirect,
a wrong secret, a wrong address) is an error, and main.py fails the run:
otherwise each run looks fine while the site stays a day behind.
"""

import logging
import os
from urllib.parse import urlparse

import requests

logger = logging.getLogger(__name__)

REVALIDATE_TIMEOUT_SECONDS = 15
SECRET_HEADER = "x-revalidate-secret"
_LOCAL_HOSTS = {"localhost", "127.0.0.1"}

# What trigger_site_revalidation returns.
DONE = "done"
SKIPPED = "skipped"  # not configured
FAILED = "failed"  # this time; the next run tries again
REFUSED = "refused"  # and will be until somebody corrects the settings
_REFUSAL_STATUSES = {401, 403, 404}
# What the website answers while it has no secret (frontend/app/api/revalidate/route.ts).
# With a 503, like an outage, which passes by itself.
_SITE_HAS_NO_SECRET = "Revalidation is not configured"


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
    try:
        parsed = urlparse(url)
    except ValueError:  # such as an unclosed bracket
        return False
    if parsed.scheme == "https" and parsed.hostname:
        return True
    # Plain http only to this machine, for testing against `pnpm dev`.
    return parsed.scheme == "http" and parsed.hostname in _LOCAL_HOSTS


def trigger_site_revalidation(session=None) -> str:
    """POST to REVALIDATE_URL. Returns DONE, SKIPPED, FAILED or REFUSED. Never raises."""
    try:
        url = os.environ.get("REVALIDATE_URL", "").strip()
        secret = os.environ.get("REVALIDATE_SECRET", "").strip()
        if not url and not secret:
            logger.info("Site revalidation skipped: REVALIDATE_URL and REVALIDATE_SECRET are not set.")
            return SKIPPED
        if not url or not secret:
            missing = "REVALIDATE_SECRET" if url else "REVALIDATE_URL"
            logger.error(f"Site revalidation refused: {missing} is not set. It takes both REVALIDATE_* settings.")
            return REFUSED
        # requests refuses such a value with a message that quotes it.
        if not (secret.isascii() and secret.isprintable()):
            logger.error(
                "Site revalidation refused: REVALIDATE_SECRET contains a line break or another "
                "character that does not belong in it. Paste it again, on one line."
            )
            return REFUSED
        if not _url_is_acceptable(url):
            logger.error("Site revalidation refused: REVALIDATE_URL must be an https URL.")
            return REFUSED

        http = session or requests
        response = http.post(
            url,
            headers={SECRET_HEADER: secret},
            timeout=REVALIDATE_TIMEOUT_SECONDS,
            # Never forward the secret to a redirect target.
            allow_redirects=False,
        )
        status = response.status_code
        if status == 200:
            logger.info("Site caches revalidated.")
            return DONE
        if 300 <= status < 400:
            logger.error(
                f"Site revalidation refused: HTTP {status} "
                f"(redirect to {response.headers.get('location')}); "
                "set REVALIDATE_URL to the final https URL."
            )
            return REFUSED
        if status in _REFUSAL_STATUSES:
            logger.error(
                f"Site revalidation refused: HTTP {status}; check that REVALIDATE_URL is right "
                "and that REVALIDATE_SECRET is the same here and in Vercel."
            )
            return REFUSED
        if status == 503 and _SITE_HAS_NO_SECRET in response.text:
            logger.error(
                "Site revalidation refused: the website has no REVALIDATE_SECRET, or one shorter "
                "than 32 characters, and shows new prices up to two hours late. Set the value from "
                "here in Vercel, for Production, and redeploy."
            )
            return REFUSED
        logger.warning(f"Site revalidation failed: HTTP {status}")
        return FAILED
    except Exception as e:  # noqa: BLE001 - a failed hook must never raise into the run
        logger.warning(f"Site revalidation request failed: {type(e).__name__}: {e}")
        return FAILED
