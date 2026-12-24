#!/usr/bin/env python3
"""
One-time backfill of product-image thumbnails.

The scraper generates a small WebP derivative alongside each product image
(see upload_thumbnail in main.py), but products imaged before that shipped
have only the full-size original. List views download whatever exists, so
until every product has a derivative the market table still streams ~91 KB
JPEGs into 56px boxes.

This downloads each product's stored image once, resizes it, and uploads
products/{id}_thumb.webp next to it. Idempotent: re-running simply overwrites
the derivatives (upsert), so an interrupted run can be restarted freely.

The frontend falls back to the full-size image whenever a derivative is
missing, so this is purely a bandwidth optimisation — nothing breaks if it
is never run, and nothing breaks halfway through.

Usage:
  python backfill_thumbnails.py              # all products with an image
  python backfill_thumbnails.py --limit 5    # smoke-test a handful first
  python backfill_thumbnails.py --force      # rebuild even if one exists
  python backfill_thumbnails.py --debug
"""
import argparse
import logging
import sys
import time
from urllib.parse import urlparse

import requests
from supabase import create_client

from secrets_loader import load_supabase_credentials

SUPABASE_URL, SUPABASE_KEY = load_supabase_credentials()

logging.basicConfig(
    level=logging.INFO,
    format='%(asctime)s - %(levelname)s - %(message)s',
    datefmt='%Y-%m-%d %H:%M:%S'
)
logger = logging.getLogger(__name__)

supabase = create_client(SUPABASE_URL, SUPABASE_KEY)

BUCKET = "product-images"


def fetch_products_with_images(batch_size=500):
    """All active products that have a stored image, ordered by id."""
    all_products = []
    offset = 0
    while True:
        response = (
            supabase.table("products")
            .select("id, image_url")
            .not_.is_("image_url", "null")
            .order("id")
            .range(offset, offset + batch_size - 1)
            .execute()
        )
        if not response.data:
            break
        all_products.extend(response.data)
        if len(response.data) < batch_size:
            break
        offset += batch_size
    return all_products


# Supabase Storage paginates list(); the default page is far smaller than the
# number of objects in products/ (one full image + one thumbnail per product,
# so 600+). Listing per product would also be one API round trip each.
STORAGE_LIST_PAGE_SIZE = 1000


def list_existing_objects() -> set:
    """Every object filename under products/, following pagination.

    Includes both full images and thumbnails; callers look up the exact
    derivative filename they care about.

    Fetched once and reused for the whole run. Supabase Storage's default page
    is 100 objects against 600+ here, so a single un-paginated listing reported
    the other ~85% as missing and a resumed or repeated backfill re-downloaded
    and re-encoded nearly the whole catalogue. Listing per product would also
    be one API round trip each.

    Returns an empty set on failure, which simply means nothing is skipped.
    """
    from main import thumbnail_object_path

    prefix = thumbnail_object_path(0).rpartition("/")[0]
    names = set()
    offset = 0
    try:
        while True:
            page = supabase.storage.from_(BUCKET).list(
                prefix,
                {"limit": STORAGE_LIST_PAGE_SIZE, "offset": offset},
            ) or []
            for item in page:
                name = item.get("name")
                if name:
                    names.add(name)
            if len(page) < STORAGE_LIST_PAGE_SIZE:
                break
            offset += STORAGE_LIST_PAGE_SIZE
    except Exception as e:
        logger.warning(
            f"Could not list existing objects ({e}); "
            f"proceeding without skip detection"
        )
        return set()

    logger.info(f"Found {len(names)} existing objects under {prefix}/")
    return names


def main():
    parser = argparse.ArgumentParser(
        description="Backfill WebP thumbnails for existing product images",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog="""
Examples:
  python backfill_thumbnails.py --limit 5    # verify output before the full run
  python backfill_thumbnails.py              # backfill everything
        """,
    )
    parser.add_argument("--limit", type=int, help="Only process the first N products")
    parser.add_argument("--force", action="store_true",
                        help="Rebuild thumbnails that already exist")
    parser.add_argument("--debug", action="store_true", help="Verbose logging")
    args = parser.parse_args()

    if args.debug:
        logger.setLevel(logging.DEBUG)

    try:
        from main import build_thumbnail, fetch_validated_image, upload_thumbnail
    except ImportError as e:
        logger.error(f"Could not import thumbnail helpers from main.py: {e}")
        return 1

    if build_thumbnail(b"") is None:
        # Distinguish "Pillow missing" from "that was not an image".
        try:
            import PIL  # noqa: F401
        except ImportError:
            logger.error(
                "Pillow is not installed in this environment. "
                "Run: pip install -r requirements.txt"
            )
            return 1

    products = fetch_products_with_images()
    if args.limit:
        products = products[: args.limit]
    logger.info(f"Found {len(products)} products with images")

    existing_objects = set() if args.force else list_existing_objects()

    # Stored images live in this project's Storage bucket; legacy rows may
    # still point at TCGplayer's CDN, which main.py's allowlist covers.
    storage_hosts = (urlparse(SUPABASE_URL).hostname or "",)

    session = requests.Session()
    built = skipped = failed = 0
    interrupted = False
    saved_bytes = 0

    try:
        for idx, product in enumerate(products, start=1):
            product_id = product["id"]
            image_url = product.get("image_url")
            logger.info(f"[{idx}/{len(products)}] Product {product_id}...")

            if not image_url:
                skipped += 1
                continue

            if not args.force:
                from main import thumbnail_object_path

                thumb_name = thumbnail_object_path(product_id).rpartition("/")[2]
                if thumb_name in existing_objects:
                    logger.debug("   Thumbnail already present, skipping")
                    skipped += 1
                    continue

            # Same SSRF, redirect, size and magic-byte guards as the scraper
            # (review F136). Never raises; logs why it refused.
            fetched = fetch_validated_image(
                image_url,
                extra_allowed_hosts=storage_hosts,
                session=session,
            )
            if fetched is None:
                failed += 1
                continue
            original, _fmt = fetched

            thumb = build_thumbnail(original)
            if not thumb:
                logger.warning("   Could not build a thumbnail from this image")
                failed += 1
                continue

            # Hand over the derivative we already built — upload_thumbnail
            # would otherwise repeat the slow method=6 WebP encode.
            if upload_thumbnail(product_id, image_bytes=original, thumb_bytes=thumb):
                built += 1
                saved_bytes += max(0, len(original) - len(thumb))
                logger.info(
                    f"   {len(original) / 1024:.0f} KB -> {len(thumb) / 1024:.0f} KB"
                )
            else:
                logger.warning("   Thumbnail upload failed")
                failed += 1

            time.sleep(0.1)  # be gentle with storage
    except KeyboardInterrupt:
        interrupted = True
        logger.info("\nInterrupted. Re-run to continue (already-built thumbs are skipped).")
    finally:
        session.close()

    logger.info("=" * 60)
    finished = not failed and not interrupted
    if finished:
        logger.info("Thumbnail backfill complete!")
    elif failed:
        logger.error(f"{failed} thumbnail(s) failed, see the lines above. Run this again to retry them.")
    logger.info(f"  Built:   {built}")
    logger.info(f"  Skipped: {skipped}")
    logger.info(f"  Failed:  {failed}")
    logger.info(f"  Approx. bytes saved per full page scroll: {saved_bytes / 1024 / 1024:.1f} MB")
    logger.info("=" * 60)
    return 0 if finished else 1


if __name__ == "__main__":
    sys.exit(main())
