"""
Price Comparison Script - Shopify vs Market Prices

Compares your Shopify listing prices (CAD) against Pokéfin market prices (USD from TCGPlayer)
to identify products that may be priced below market value.

Uses the latest USD/CAD exchange rate from Bank of Canada (stored in Pokéfin).

Usage:
  python compare_prices.py                                 # Compare prices from CSV export
  python compare_prices.py --threshold 10                  # Alert if Shopify is 10%+ below market
  python compare_prices.py --export alerts.csv             # Export alerts to CSV
  python compare_prices.py --show-usd                      # Show USD prices alongside CAD
  python compare_prices.py --shopify-source api            # Pull Shopify prices via Admin API
  SHOPIFY_ADMIN_API_TOKEN=... python compare_prices.py --shopify-source api --shopify-domain my-store.myshopify.com

The Shopify Admin API token is read from SHOPIFY_ADMIN_API_TOKEN in the
environment (or the local secretsFile.py), never from the command line: argv
is visible to every local user via ps and is saved in shell history. To keep
it out of history too, type it at a prompt:
  read -rs SHOPIFY_ADMIN_API_TOKEN && export SHOPIFY_ADMIN_API_TOKEN
This script only reads products and their costs, so a custom-app token with
read_products scope is enough. Shopify leaves the costs out for an app without
the permission "View product costs"; the report then shows them as N/A.
"""

import argparse
import csv
import logging
import os
import time
import requests
from database import connect
from secrets_loader import (
    SHOPIFY_API_VERSION as DEFAULT_SHOPIFY_API_VERSION,
    load_shopify_credentials,
    load_supabase_credentials,
)
from update_shopify_skus import (
    OPTION_COLUMNS, cell, doubtful_listings, load_shopify_export, shopify_columns, variant_title,
)

SUPABASE_URL, SUPABASE_KEY = load_supabase_credentials()
try:
    SHOPIFY_STORE_DOMAIN, SHOPIFY_ADMIN_API_TOKEN, SHOPIFY_API_VERSION = (
        load_shopify_credentials()
    )
except RuntimeError:
    SHOPIFY_STORE_DOMAIN = ""
    SHOPIFY_ADMIN_API_TOKEN = ""
    SHOPIFY_API_VERSION = DEFAULT_SHOPIFY_API_VERSION

# === Logging Setup ===
logging.basicConfig(
    level=logging.INFO,
    format='%(asctime)s - %(levelname)s - %(message)s',
    datefmt='%Y-%m-%d %H:%M:%S'
)
logger = logging.getLogger(__name__)

# === Supabase Setup ===
supabase = connect(SUPABASE_URL, SUPABASE_KEY)


def _get_shopify_credentials(domain_arg: str | None, api_version_arg: str | None) -> tuple[str, str, str]:
    """Resolve Shopify credentials. The token comes from the environment or secretsFile.py only."""
    domain = (domain_arg or os.getenv("SHOPIFY_STORE_DOMAIN") or SHOPIFY_STORE_DOMAIN or "").strip()
    token = (os.getenv("SHOPIFY_ADMIN_API_TOKEN") or SHOPIFY_ADMIN_API_TOKEN or "").strip()
    api_version = (api_version_arg or os.getenv("SHOPIFY_API_VERSION") or SHOPIFY_API_VERSION).strip()
    return domain, token, api_version


# A single query may cost 1,000 points, and each variant here costs about 5.
SHOPIFY_VARIANTS_QUERY = """
query Variants($cursor: String) {
  productVariants(first: 100, after: $cursor) {
    nodes {
      sku
      price
      selectedOptions { value }
      product { title handle tags }
      %s
    }
    pageInfo { hasNextPage endCursor }
  }
}
"""
SHOPIFY_COST_FIELDS = "inventoryItem { unitCost { amount } }"
# Waits before the next try, in seconds: 30 in all, in which a shop's query
# budget fills up again.
SHOPIFY_RETRY_DELAYS = (2, 4, 8, 16)


def _shopify_error_codes(errors: list) -> set:
    return {
        (error.get("extensions") or {}).get("code") for error in errors if isinstance(error, dict)
    }


def _ask_shopify(domain: str, token: str, api_version: str, query: str, variables: dict) -> tuple[dict, list]:
    """
    One GraphQL request: (data, errors). A time-out, a 429, a 5xx and a
    throttled answer are tried again; anything else that is not an answer ends
    the script with the reason.
    """
    reason = None
    for delay in (0, *SHOPIFY_RETRY_DELAYS):
        if reason:
            logger.warning(f"Shopify did not answer ({reason}); trying again in {delay} s")
            time.sleep(delay)
        try:
            response = requests.post(
                f"https://{domain}/admin/api/{api_version}/graphql.json",
                headers={"X-Shopify-Access-Token": token, "Accept": "application/json"},
                json={"query": query, "variables": variables},
                timeout=30,
                # Never forward the token to a redirect target.
                allow_redirects=False,
            )
        except requests.RequestException as e:
            reason = type(e).__name__
            continue
        if response.status_code == 429 or response.status_code >= 500:
            reason = f"HTTP {response.status_code}"
            continue
        if response.status_code != 200:
            _raise_shopify_http_error(response, domain, api_version)
        try:
            payload = response.json()
        except ValueError:
            payload = None
        if not isinstance(payload, dict):
            raise SystemExit(f"Shopify's answer could not be read. Verify the store domain ({domain}).")
        # GraphQL reports its errors inside a 200 answer.
        errors = payload.get("errors") or []
        errors = errors if isinstance(errors, list) else [{"message": str(errors)}]
        codes = _shopify_error_codes(errors)
        if codes & {"THROTTLED", "INTERNAL_SERVER_ERROR"}:
            reason = "throttled" if "THROTTLED" in codes else "internal error"
            continue
        return payload.get("data") or {}, errors
    raise SystemExit(f"Shopify did not answer ({reason}), so no prices were compared. Try again in a few minutes.")


def _to_amount(value) -> float | None:
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def fetch_shopify_products_api(domain: str, token: str, api_version: str) -> dict:
    """Fetch every variant with a SKU, its price and its cost via Shopify's GraphQL Admin API."""
    if not domain or not token:
        raise ValueError(
            "Shopify domain/token missing. Set SHOPIFY_STORE_DOMAIN (or --shopify-domain) and "
            "SHOPIFY_ADMIN_API_TOKEN in the environment, or in secretsFile.py"
        )

    logger.info("Fetching Shopify products via Admin API...")

    products: dict[str, dict] = {}
    # sku -> titles of every variant that carried it (review N08).
    duplicate_titles: dict[str, list[str]] = {}
    with_costs = True
    cursor = None

    while True:
        query = SHOPIFY_VARIANTS_QUERY % (SHOPIFY_COST_FIELDS if with_costs else "")
        data, errors = _ask_shopify(domain, token, api_version, query, {"cursor": cursor})
        if "ACCESS_DENIED" in _shopify_error_codes(errors):
            if not with_costs:
                raise SystemExit(SHOPIFY_FORBIDDEN)
            with_costs = False  # the prices may still be readable
            continue
        page = data.get("productVariants")
        if errors or not isinstance(page, dict):
            messages = "; ".join(str(e.get("message") if isinstance(e, dict) else e) for e in errors)
            raise SystemExit(f"Shopify refused the request: {messages or 'the answer has no products'}")

        for variant in page.get("nodes") or []:
            product = variant.get("product") or {}
            title = variant_title(
                (product.get("title") or "").strip(),
                (option.get("value") for option in variant.get("selectedOptions") or []),
            )
            sku = (variant.get("sku") or "").strip()
            price = _to_amount(variant.get("price"))
            if not sku or price is None:
                continue
            if sku in products:
                duplicate_titles.setdefault(sku, [products[sku]["title"]]).append(title or sku)
            unit_cost = (variant.get("inventoryItem") or {}).get("unitCost") or {}
            products[sku] = {
                "sku": sku,
                "title": title or sku,
                "shopify_price": price,
                "shopify_cost": _to_amount(unit_cost.get("amount")),
                "handle": (product.get("handle") or "").strip(),
                "tags": ", ".join(product.get("tags") or []),
            }

        page_info = page.get("pageInfo") or {}
        next_cursor = page_info.get("endCursor") if page_info.get("hasNextPage") else None
        if not next_cursor or next_cursor == cursor:
            break
        cursor = next_cursor

    warn_about_repeated_skus(duplicate_titles)
    if products and all(product["shopify_cost"] is None for product in products.values()):
        logger.warning(
            "Shopify gave no cost for any product, so costs, profits and margins are N/A. Either no "
            'product has a "Cost per item", or the app lacks the permission "View product costs".'
        )
    logger.info(f"Fetched {len(products)} Shopify products with SKUs via API")
    return products


def warn_about_repeated_skus(duplicate_titles: dict[str, list[str]]) -> None:
    """
    Products are keyed by SKU, so all but the last listing with a given SKU
    silently drop out of the comparison. Say so.
    """
    if duplicate_titles:
        logger.warning(
            f"{len(duplicate_titles)} SKU(s) are used more than once in Shopify; only the last "
            "listing or variant of each is compared. Give every one its own SKU: "
            + "; ".join(
                f"{sku} ({', '.join(titles)})" for sku, titles in sorted(duplicate_titles.items())
            )
        )


SHOPIFY_FORBIDDEN = (
    "Shopify API forbidden (403). Ensure the app has the read_products scope "
    "and reinstall the app to apply scope changes."
)


def _raise_shopify_http_error(response: requests.Response, domain: str, api_version: str) -> None:
    """End the script with a friendly error for an HTTP status that asking again does not change."""
    status = response.status_code
    if status == 401:
        raise SystemExit(
            "Shopify API unauthorized (401). Check that the app is installed on the store and "
            "the Admin API access token is correct."
        )
    if status == 403:
        raise SystemExit(SHOPIFY_FORBIDDEN)
    if status == 404:
        raise SystemExit(
            f"Shopify API not found (404). Verify the store domain ({domain}) and API version "
            f"({api_version}). Try --shopify-api-version {DEFAULT_SHOPIFY_API_VERSION} if unsure."
        )
    if 300 <= status < 400:
        raise SystemExit(
            f"{domain} redirects to {response.headers.get('Location')}. Use the store's own "
            "address, your-store.myshopify.com."
        )
    raise SystemExit(f"Shopify API error (HTTP {status}).")


RATE_READ_ATTEMPTS = 3
RATE_RETRY_DELAY_SECONDS = 2


def fetch_exchange_rate() -> tuple[float, str]:
    """
    The latest USD/CAD exchange rate from Pokéfin and its date (YYYY-MM-DD).

    Without a rate there is nothing to compare: the script stops instead of
    using a made-up one, which would call listings below market "OK".
    """
    logger.info("Fetching latest USD/CAD exchange rate...")

    for attempt in range(1, RATE_READ_ATTEMPTS + 1):
        try:
            rows = supabase.table("exchange_rates").select(
                "usd_to_cad, recorded_at"
            ).order("recorded_at", desc=True, nullsfirst=False).limit(1).execute().data
            break
        except Exception as e:
            logger.warning(f"Could not read the exchange rate (attempt {attempt} of {RATE_READ_ATTEMPTS}): {e}")
            if attempt < RATE_READ_ATTEMPTS:
                time.sleep(RATE_RETRY_DELAY_SECONDS)
    else:
        raise SystemExit(
            "The USD/CAD exchange rate could not be read, so no prices were compared. "
            "Try again in a few minutes."
        )

    if not rows:
        raise SystemExit(
            "Pokéfin has no USD/CAD exchange rate yet, so no prices were compared. "
            "Run the scraper once (python main.py --run-now); it stores the rate."
        )
    rate, rate_date = rows[0]["usd_to_cad"], str(rows[0]["recorded_at"])[:10]
    logger.info(f"Exchange rate: 1 USD = {rate:.4f} CAD (from {rate_date})")
    return rate, rate_date


def load_shopify_products(filepath: str) -> dict:
    """Load every variant with a SKU and a price from a Shopify export."""
    products = {}
    titles: dict[str, str] = {}
    tags: dict[str, str] = {}
    duplicate_titles: dict[str, list[str]] = {}

    header, rows = load_shopify_export(filepath)
    columns = shopify_columns(header, required=("sku", "price"))

    for row in rows:
        sku = cell(row, columns, "sku")
        handle = cell(row, columns, "handle")

        # Only the first variant's row has the listing's title and tags.
        if cell(row, columns, "title"):
            titles[handle] = cell(row, columns, "title")
            tags[handle] = cell(row, columns, "tags")

        # Image rows have no SKU
        price = _to_amount(cell(row, columns, "price"))
        if not sku or price is None:
            continue
        title = variant_title(titles.get(handle) or handle or sku, (cell(row, columns, name) for name in OPTION_COLUMNS))
        if sku in products:
            duplicate_titles.setdefault(sku, [products[sku]['title']]).append(title)
        products[sku] = {
            'sku': sku,
            'title': title,
            'shopify_price': price,
            'shopify_cost': _to_amount(cell(row, columns, "cost")),
            'handle': handle,
            'tags': tags.get(handle, ""),
        }

    warn_about_repeated_skus(duplicate_titles)
    return products


def fetch_pokefin_prices() -> dict:
    """
    Market prices from Pokéfin, keyed by SKU: active products only, and only a
    price the website itself would show (review N08). get_market_product_summaries
    withholds a price recorded more than 14 days ago; such a product comes back
    with market_price None and is reported under "no market price" instead of
    being compared against a months-old number. price_date is the day the
    newest price was recorded.
    """
    logger.info("Fetching market prices from Pokéfin...")

    try:
        response = supabase.rpc("get_market_product_summaries", {}).execute()
        return {
            row["sku"]: {
                'sku': row["sku"],
                'market_price': row.get('usd_price'),
                'price_date': (row.get('price_recorded_at') or '')[:10] or None,
                'last_updated': row.get('last_updated'),
                'set_name': row.get('set_name') or 'Unknown',
                'product_type': row.get('product_type_label') or row.get('product_type_name') or 'Unknown',
                'generation': row.get('generation_name') or '',
                'set_code': row.get('set_code') or '',
                'variant': row.get('variant') or '',
            }
            for row in response.data or []
            if row.get('sku')
        }

    except Exception as e:
        error_msg = str(e)
        if "402" in error_msg or "quota" in error_msg.lower():
            logger.error("Supabase storage quota exceeded. Please resolve at https://supabase.help")
            raise SystemExit("Database unavailable - storage quota exceeded")
        raise


def compare_prices(shopify_products: dict, pokefin_products: dict, exchange_rate: float, threshold_pct: float = 0,
                   rate_date: str = "", doubts: dict[str, str] | None = None) -> dict:
    """
    Compare prices between Shopify (CAD) and Pokéfin (USD converted to CAD).
    `doubts` comes from sku_doubts().
    """
    results = {
        'matched': [],
        'below_market': [],
        'above_market': [],
        'no_market_price': [],
        'shopify_only': [],
        'pokefin_only': [],
        'exchange_rate': exchange_rate,
        'rate_date': rate_date,
    }

    # Find matches and compare
    for sku, shopify in shopify_products.items():
        shopify = {**shopify, 'sku_doubt': (doubts or {}).get(sku)}
        if sku in pokefin_products:
            pokefin = pokefin_products[sku]
            market_price_usd = pokefin.get('market_price')
            shopify_price_cad = shopify.get('shopify_price')
            shopify_cost = shopify.get('shopify_cost')

            if market_price_usd is None:
                results['no_market_price'].append({
                    **shopify,
                    **pokefin,
                    'shopify_profit': _calculate_profit(shopify_price_cad, shopify_cost),
                    'shopify_profit_pct': _calculate_profit_pct(shopify_price_cad, shopify_cost),
                })
                continue

            # Convert USD market price to CAD
            market_price_cad = market_price_usd * exchange_rate

            # Calculate difference (both in CAD now)
            diff = shopify_price_cad - market_price_cad
            diff_pct = (diff / market_price_cad) * 100 if market_price_cad > 0 else 0

            comparison = {
                **shopify,
                'market_price_usd': market_price_usd,
                'market_price_cad': market_price_cad,
                'difference': diff,
                'difference_pct': diff_pct,
                'shopify_profit': _calculate_profit(shopify_price_cad, shopify_cost),
                'shopify_profit_pct': _calculate_profit_pct(shopify_price_cad, shopify_cost),
                'market_profit': _calculate_profit(market_price_cad, shopify_cost),
                'market_profit_pct': _calculate_profit_pct(market_price_cad, shopify_cost),
                'set_name': pokefin.get('set_name'),
                'product_type': pokefin.get('product_type'),
                'last_updated': pokefin.get('last_updated'),
                'price_date': pokefin.get('price_date'),
            }

            results['matched'].append(comparison)

            # Categorize by threshold
            if diff_pct < -threshold_pct:
                results['below_market'].append(comparison)
            elif diff_pct > threshold_pct:
                results['above_market'].append(comparison)
        else:
            results['shopify_only'].append(shopify)

    # Find Pokéfin products not in Shopify
    for sku, pokefin in pokefin_products.items():
        if sku not in shopify_products:
            results['pokefin_only'].append(pokefin)

    return results


def sku_doubts(shopify_products: dict, pokefin_products: dict) -> dict[str, str]:
    """
    SKUs whose listing has a title that does not fit the product the SKU stands
    for, each with the reason. Prices are compared by SKU alone, and a SKU can
    be the wrong one: copied to another listing, or the old SKU of a product
    whose variant was corrected, which generate_skus.py gave to a new product.
    """
    doubts = {}
    for listing in doubtful_listings(list(shopify_products.values()), list(pokefin_products.values())):
        product = pokefin_products[listing["sku"]]
        variant = f" ({product['variant']})" if product['variant'] else ""
        doubts[listing["sku"]] = " ".join(filter(None, [
            f"This SKU is {product['set_name']} {product['product_type']}{variant}.", listing["reason"]]))
    return doubts


def _title(item: dict) -> str:
    """A listing's title, marked when its SKU may belong to another product."""
    return f"{item['title']}  <- check the SKU" if item.get('sku_doubt') else item['title']


def _calculate_profit(price: float | None, cost: float | None) -> float | None:
    if price is None or cost is None:
        return None
    return price - cost


def _calculate_profit_pct(price: float | None, cost: float | None) -> float | None:
    if price is None or cost is None or price == 0:
        return None
    return ((price - cost) / price) * 100


def _fmt_currency(value: float | None, width: int) -> str:
    if value is None:
        return f"{'N/A':>{width}}"
    return f"${value:>{width - 1}.2f}"


def _fmt_signed_currency(value: float | None, width: int) -> str:
    if value is None:
        return f"{'N/A':>{width}}"
    sign = "-" if value < 0 else "+"
    return f"{sign}${abs(value):>{width - 2}.2f}"


def _fmt_percent(value: float | None, width: int, show_sign: bool = False) -> str:
    if value is None:
        return f"{'N/A':>{width}}"
    if show_sign and value >= 0:
        return f"+{value:>{width - 1}.1f}%"
    return f"{value:>{width}.1f}%"


def print_report(results: dict, threshold_pct: float, show_usd: bool = False):
    """Print price comparison report."""
    matched = results['matched']
    below = results['below_market']
    above = results['above_market']
    no_price = results['no_market_price']
    shopify_only = results['shopify_only']
    pokefin_only = results['pokefin_only']
    exchange_rate = results['exchange_rate']

    print("\n" + "=" * 100)
    print("PRICE COMPARISON REPORT - Shopify (CAD) vs Market (USD → CAD)")
    print("=" * 100)
    print(f"Exchange Rate:            1 USD = {exchange_rate:.4f} CAD (Bank of Canada rate of {results['rate_date']})")
    print("Market prices:            the website's current price; one older than 14 days")
    print("                          counts as no market price (same rule as the website)")
    print(f"Total matched by SKU:     {len(matched)}")
    print(f"Below market (>{threshold_pct}%):    {len(below)}")
    print(f"Above market (>{threshold_pct}%):    {len(above)}")
    print(f"No market price:          {len(no_price)}")
    print(f"Shopify only (no match):  {len(shopify_only)}")
    print(f"Pokéfin only (not sold):  {len(pokefin_only)}")
    print("=" * 100)

    doubtful = [item for item in (*matched, *no_price) if item.get('sku_doubt')]
    if doubtful:
        print("\n⚠️  SKUS THAT MAY BELONG TO ANOTHER PRODUCT:")
        print("Prices are compared by SKU alone, so these listings may be compared with the wrong product.")
        print("Check them first. If the SKU is wrong, change it in Shopify.")
        print("-" * 100)
        for item in doubtful:
            print(f"  {item['title']} has {item['sku']}")
            print(f"    {item['sku_doubt']}")

    # Alert: Below market
    if below:
        print("\n🚨 BELOW MARKET VALUE - Consider raising prices:")
        print("-" * 100)
        if show_usd:
            print(
                f"{'SKU':<22} {'Shopify':>12} {'Cost':>10} {'Market USD':>11} "
                f"{'Market':>11} {'Diff':>10} {'%':>7}  Product"
            )
        else:
            print(
                f"{'SKU':<22} {'Shopify':>12} {'Cost':>10} {'Market':>12} {'Diff':>10} {'Diff %':>8}  Product"
            )
        print("-" * 100)

        for item in sorted(below, key=lambda x: x['difference_pct']):
            shopify_price_str = _fmt_currency(item['shopify_price'], 12)
            shopify_cost_str = _fmt_currency(item.get('shopify_cost'), 10)
            diff_str = _fmt_signed_currency(item['difference'], 10)
            diff_pct_str = f"{item['difference_pct']:>6.1f}%"
            if show_usd:
                market_usd_str = _fmt_currency(item['market_price_usd'], 11)
                market_cad_str = _fmt_currency(item['market_price_cad'], 11)
                print(
                    f"{item['sku']:<22} {shopify_price_str} {shopify_cost_str} {market_usd_str} "
                    f"{market_cad_str} {diff_str} {diff_pct_str}  "
                    f"{_title(item)}"
                )
            else:
                market_cad_str = _fmt_currency(item['market_price_cad'], 12)
                diff_pct_str = f"{item['difference_pct']:>7.1f}%"
                print(
                    f"{item['sku']:<22} {shopify_price_str} {shopify_cost_str} "
                    f"{market_cad_str} {diff_str} {diff_pct_str}  {_title(item)}"
                )

    # Info: Above market
    if above:
        print("\n📈 ABOVE MARKET VALUE - Competitive pricing:")
        print("-" * 100)
        if show_usd:
            print(
                f"{'SKU':<22} {'Shopify':>12} {'Cost':>10} {'Market USD':>11} "
                f"{'Market':>11} {'Diff':>10} {'%':>7}  Product"
            )
        else:
            print(
                f"{'SKU':<22} {'Shopify':>12} {'Cost':>10} {'Market':>12} {'Diff':>10} {'Diff %':>8}  Product"
            )
        print("-" * 100)

        for item in sorted(above, key=lambda x: -x['difference_pct'])[:10]:
            shopify_price_str = _fmt_currency(item['shopify_price'], 12)
            shopify_cost_str = _fmt_currency(item.get('shopify_cost'), 10)
            diff_str = _fmt_signed_currency(item['difference'], 10)
            diff_pct_str = f"+{item['difference_pct']:>5.1f}%" if item['difference_pct'] >= 0 else f"{item['difference_pct']:>6.1f}%"
            if show_usd:
                market_usd_str = _fmt_currency(item['market_price_usd'], 11)
                market_cad_str = _fmt_currency(item['market_price_cad'], 11)
                print(
                    f"{item['sku']:<22} {shopify_price_str} {shopify_cost_str} {market_usd_str} "
                    f"{market_cad_str} {diff_str} {diff_pct_str}  "
                    f"{_title(item)}"
                )
            else:
                market_cad_str = _fmt_currency(item['market_price_cad'], 12)
                diff_pct_str = f"+{item['difference_pct']:>6.1f}%" if item['difference_pct'] >= 0 else f"{item['difference_pct']:>7.1f}%"
                print(
                    f"{item['sku']:<22} {shopify_price_str} {shopify_cost_str} "
                    f"{market_cad_str} {diff_str} {diff_pct_str}  {_title(item)}"
                )

        if len(above) > 10:
            print(f"  ... and {len(above) - 10} more above market")

    # All matched prices
    if matched:
        print("\n📊 ALL MATCHED PRODUCTS:")
        print("-" * 100)
        if show_usd:
            print(
                f"{'SKU':<22} {'Shopify':>12} {'Cost':>10} {'Market USD':>11} "
                f"{'Market':>11} {'Diff':>10} {'%':>7}  Status"
            )
        else:
            print(
                f"{'SKU':<22} {'Shopify':>12} {'Cost':>10} {'Market':>12} {'Diff':>10} {'Diff %':>8}  Status"
            )
        print("-" * 100)

        for item in sorted(matched, key=lambda x: x['difference_pct']):
            diff_pct = item['difference_pct']
            if diff_pct < -threshold_pct:
                status = "⚠️  BELOW"
            elif diff_pct > threshold_pct:
                status = "📈 ABOVE"
            else:
                status = "✓  OK"
            if item.get('sku_doubt'):
                status += " (check the SKU)"

            shopify_price_str = _fmt_currency(item['shopify_price'], 12)
            shopify_cost_str = _fmt_currency(item.get('shopify_cost'), 10)
            diff_str = _fmt_signed_currency(item['difference'], 10)
            pct_str = f"{item['difference_pct']:>6.1f}%" if item['difference_pct'] >= 0 else f"{item['difference_pct']:>6.1f}%"

            if show_usd:
                market_usd_str = _fmt_currency(item['market_price_usd'], 11)
                market_cad_str = _fmt_currency(item['market_price_cad'], 11)
                print(
                    f"{item['sku']:<22} {shopify_price_str} {shopify_cost_str} {market_usd_str} "
                    f"{market_cad_str} {diff_str} {pct_str}  {status}"
                )
            else:
                market_cad_str = _fmt_currency(item['market_price_cad'], 12)
                print(
                    f"{item['sku']:<22} {shopify_price_str} {shopify_cost_str} "
                    f"{market_cad_str} {diff_str} {pct_str}  {status}"
                )

    # Shopify products without match
    if shopify_only:
        print("\n⚠️  SHOPIFY PRODUCTS WITHOUT POKEFIN MATCH:")
        print("-" * 100)
        for item in shopify_only:
            shopify_price_str = _fmt_currency(item['shopify_price'], 10)
            shopify_cost_str = _fmt_currency(item.get('shopify_cost'), 10)
            print(
                f"  {item['sku']:<25} {shopify_price_str} {shopify_cost_str}  {item['title']}"
            )

    # No market price
    if no_price:
        print("\n❓ MATCHED BUT NO MARKET PRICE (needs price update):")
        print("-" * 100)
        for item in no_price:
            shopify_price_str = _fmt_currency(item['shopify_price'], 10)
            shopify_cost_str = _fmt_currency(item.get('shopify_cost'), 10)
            last_priced = f"last priced {item['price_date']}" if item.get('price_date') else "never priced"
            print(
                f"  {item['sku']:<25} {shopify_price_str} {shopify_cost_str}  {_title(item)}  ({last_priced})"
            )

    if matched:
        print("\n💰 SHOPIFY PROFIT SUMMARY (ALL MATCHED PRODUCTS):")
        print("-" * 100)
        print(
            f"{'SKU':<22} {'Shopify':>10} {'Cost':>10} {'Profit':>10} {'Margin':>9}"
        )
        print("-" * 100)

        for item in sorted(
            matched,
            key=lambda x: (x.get('shopify_profit_pct') is None, x.get('shopify_profit_pct', 0))
        ):
            shopify_price_str = _fmt_currency(item['shopify_price'], 10)
            shopify_cost_str = _fmt_currency(item.get('shopify_cost'), 10)
            shopify_profit_str = _fmt_signed_currency(item.get('shopify_profit'), 10)
            shopify_profit_pct_str = _fmt_percent(item.get('shopify_profit_pct'), 9)
            print(
                f"{item['sku']:<22} {shopify_price_str} {shopify_cost_str} {shopify_profit_str} {shopify_profit_pct_str}"
            )

        print("\n💰 MARKET PROFIT SUMMARY (ALL MATCHED PRODUCTS):")
        print("-" * 100)
        if show_usd:
            print(
                f"{'SKU':<22} {'Market USD':>11} {'Market':>10} {'Cost':>10} {'Profit':>10} {'Margin':>9}"
            )
        else:
            print(
                f"{'SKU':<22} {'Market':>10} {'Cost':>10} {'Profit':>10} {'Margin':>9}"
            )
        print("-" * 100)

        for item in sorted(
            matched,
            key=lambda x: (x.get('market_profit_pct') is None, x.get('market_profit_pct', 0))
        ):
            market_cad_str = _fmt_currency(item['market_price_cad'], 10)
            market_profit_str = _fmt_signed_currency(item.get('market_profit'), 10)
            market_profit_pct_str = _fmt_percent(item.get('market_profit_pct'), 9)
            shopify_cost_str = _fmt_currency(item.get('shopify_cost'), 10)

            if show_usd:
                market_usd_str = _fmt_currency(item['market_price_usd'], 11)
                print(
                    f"{item['sku']:<22} {market_usd_str} {market_cad_str} {shopify_cost_str} "
                    f"{market_profit_str} {market_profit_pct_str}"
                )
            else:
                print(
                    f"{item['sku']:<22} {market_cad_str} {shopify_cost_str} {market_profit_str} {market_profit_pct_str}"
                )

    print()


def export_alerts(results: dict, filepath: str, threshold_pct: float):
    """Export every listing the report counts to CSV."""
    exchange_rate = results['exchange_rate']

    with open(filepath, 'w', newline='', encoding='utf-8') as f:
        writer = csv.writer(f)
        writer.writerow([
            'SKU', 'Title', 'Shopify Price', 'Shopify Cost', 'Shopify Profit',
            'Market Price (USD)', 'Market Price', 'Market Profit',
            'Difference', 'Difference (%)', 'Status', 'Set', 'Product Type', 'Exchange Rate', 'Price Date',
            'Exchange Rate Date', 'SKU Check'
        ])

        for item in sorted(results['matched'], key=lambda x: x['difference_pct']):
            diff_pct = item['difference_pct']
            if diff_pct < -threshold_pct:
                status = "BELOW MARKET"
            elif diff_pct > threshold_pct:
                status = "ABOVE MARKET"
            else:
                status = "OK"

            writer.writerow([
                item['sku'],
                item['title'],
                f"{item['shopify_price']:.2f}",
                f"{item.get('shopify_cost'):.2f}" if item.get('shopify_cost') is not None else '',
                f"{item.get('shopify_profit'):.2f}" if item.get('shopify_profit') is not None else '',
                f"{item['market_price_usd']:.2f}",
                f"{item['market_price_cad']:.2f}",
                f"{item.get('market_profit'):.2f}" if item.get('market_profit') is not None else '',
                f"{item['difference']:.2f}",
                f"{item['difference_pct']:.1f}",
                status,
                item.get('set_name', ''),
                item.get('product_type', ''),
                f"{exchange_rate:.4f}",
                item.get('price_date') or '',
                results['rate_date'],
                item.get('sku_doubt') or '',
            ])

        # Listings that cannot be compared
        for status, item in [
            *(('NO MARKET PRICE', item) for item in results['no_market_price']),
            *(('NO MATCH', item) for item in results['shopify_only']),
        ]:
            writer.writerow([
                item['sku'],
                item['title'],
                f"{item['shopify_price']:.2f}",
                f"{item.get('shopify_cost'):.2f}" if item.get('shopify_cost') is not None else '',
                f"{_calculate_profit(item['shopify_price'], item.get('shopify_cost')):.2f}" if item.get('shopify_cost') is not None else '',
                *[''] * 5,  # market price, market profit and difference columns
                status,
                item.get('set_name', ''),
                item.get('product_type', ''),
                '',  # no exchange rate was used
                item.get('price_date') or '',
                '',
                item.get('sku_doubt') or '',
            ])

    logger.info(f"Exported price comparison to: {filepath}")


def main():
    parser = argparse.ArgumentParser(
        description="Compare Shopify prices (CAD) vs Pokéfin market prices (USD)",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=__doc__
    )
    parser.add_argument(
        "--shopify",
        default="products_export.csv",
        help="Path to Shopify products export CSV (default: products_export.csv)"
    )
    parser.add_argument(
        "--shopify-source",
        choices=["csv", "api"],
        default="csv",
        help="Shopify data source: csv (default) or api"
    )
    parser.add_argument(
        "--shopify-domain",
        help="Shopify store domain (e.g., my-store.myshopify.com)."
    )
    # Removed option, kept hidden only to fail with a clear message instead
    # of argparse echoing the token back in an "unrecognized arguments" error.
    parser.add_argument(
        "--shopify-token",
        help=argparse.SUPPRESS,
    )
    parser.add_argument(
        "--shopify-api-version",
        help=f"Shopify Admin API version (default: SHOPIFY_API_VERSION, or {DEFAULT_SHOPIFY_API_VERSION})."
    )
    parser.add_argument(
        "--threshold",
        type=float,
        default=5.0,
        help="Alert threshold percentage (default: 5.0 = alert if >5%% below/above market)"
    )
    parser.add_argument(
        "--export",
        help="Export results to CSV file"
    )
    parser.add_argument(
        "--show-usd",
        action="store_true",
        help="Show USD prices alongside CAD in the report"
    )

    args = parser.parse_args()
    if args.shopify_token is not None:
        parser.error(
            "--shopify-token was removed because command-line arguments are "
            "visible to other users and saved in shell history. Set "
            "SHOPIFY_ADMIN_API_TOKEN in the environment instead."
        )

    # Fetch exchange rate first
    exchange_rate, rate_date = fetch_exchange_rate()

    # Load Shopify products
    if args.shopify_source == "api":
        domain, token, api_version = _get_shopify_credentials(
            args.shopify_domain,
            args.shopify_api_version,
        )
        shopify_products = fetch_shopify_products_api(domain, token, api_version)
    else:
        logger.info(f"Loading Shopify products: {args.shopify}")
        shopify_products = load_shopify_products(args.shopify)
        logger.info(f"Loaded {len(shopify_products)} Shopify products with SKUs")

    # Fetch Pokéfin market prices
    pokefin_products = fetch_pokefin_prices()
    logger.info(f"Fetched {len(pokefin_products)} Pokéfin products with SKUs")

    # Compare prices (converting USD to CAD)
    results = compare_prices(shopify_products, pokefin_products, exchange_rate, args.threshold, rate_date,
                             sku_doubts(shopify_products, pokefin_products))

    # Print report
    print_report(results, args.threshold, args.show_usd)

    # Export if requested
    if args.export:
        export_alerts(results, args.export, args.threshold)
        print(f"✓ Exported to: {args.export}")


if __name__ == "__main__":
    main()
