"""
Shared reading of TCGplayer price-history answers.

main.py, backfill_historical_prices.py and backfill_sales_volume.py each used
to carry their own copy of the result picker, and all three silently took the
first result of any language when the product's own language was missing. A
Japanese box then got the English price and the English sales.
"""

import re


def requested_languages(preferred_language):
    """
    The languages a product URL pins (?Language=...), lower-cased, as a set.

    Empty when the URL pins none. "all" is TCGplayer's way of saying "do not
    filter", not a language.
    """
    names = {
        name.strip().lower()
        for name in re.split(r"[|,]", preferred_language or "")
        if name.strip()
    }
    return set() if "all" in names else names


def select_api_result(data, preferred_variant=None, preferred_language=None):
    """
    The one entry of a price-history answer that describes this product, or
    None when the answer has nothing for it.

    Language is strict: when the product URL pins a language and the answer
    names other languages only, the result is None. Another language is another
    market, so "no answer" is right and any substitute is wrong. An answer that
    names no language at all cannot contradict the URL and is accepted.

    Variant is a preference, not a filter: products.variant holds our own
    labels ("Pokemon Center", "Ice Rider"), while TCGplayer uses "Normal" for
    sealed product, so most labelled products never match by name.
    """
    results = data.get("result") if isinstance(data, dict) else None
    results = [r for r in (results or []) if isinstance(r, dict)]
    if not results:
        return None

    wanted = requested_languages(preferred_language)
    if wanted and any(r.get("language") for r in results):
        results = [
            r for r in results
            if str(r.get("language") or "").strip().lower() in wanted
        ]
        if not results:
            return None

    if preferred_variant:
        matches = [r for r in results if r.get("variant") == preferred_variant]
        if matches:
            results = matches

    return results[0]
