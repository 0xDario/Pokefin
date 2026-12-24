"""
Update Shopify Product Export with SKUs from Pokéfin

This script matches products between your Shopify export (products_export.csv)
and the Pokéfin SKU mapping (sku_mapping.csv), then outputs an updated CSV
ready for Shopify import.

Usage:
  python update_shopify_skus.py                    # Preview matches
  python update_shopify_skus.py --apply            # Generate updated CSV
  python update_shopify_skus.py --apply --output updated_products.csv
"""

import argparse
import csv
import re
import logging
import unicodedata
from difflib import SequenceMatcher
from functools import lru_cache

# === Logging Setup ===
logging.basicConfig(
    level=logging.INFO,
    format='%(asctime)s - %(levelname)s - %(message)s',
    datefmt='%Y-%m-%d %H:%M:%S'
)
logger = logging.getLogger(__name__)

# === Reading a title as words ===
# Shorthand and plurals in listing titles, written out the way the catalogue does.
SPELLED_OUT = [
    (r"\betbs?\b", "elite trainer box"),
    (r"\bupcs?\b", "ultra premium collection"),
    (r"\b(18|24|30|36)\s*(booster\s*)?packs?\b", " "),  # what a booster box holds
    (r"\b(sv|swsh|sm|xy|me)\s?\d+( 5)?\b|\b(sv|swsh)\b", " "),  # set numbers: "SV10", "SV3.5"
    (r"\bboxes\b", "box"),
    (r"\b(pack|bundle|collection|blister|tin)s\b", r"\1"),
]

# Words that say nothing about which product a listing is.
NOISE_WORDS = {
    "a", "and", "base", "brand", "card", "cards", "center", "display", "edition", "english",
    "exclusive", "expansion", "factory", "game", "in", "miscellaneous", "new", "of", "official",
    "pokemon", "sealed", "series", "set", "tcg", "the", "trading", "with",
}

LANGUAGE_WORDS = {
    "japanese": "Japanese", "japan": "Japanese",
    "korean": "Korean", "korea": "Korean",
    "chinese": "Chinese", "china": "Chinese",
}

# Below this a listing is reported as unmatched. An unmatched listing keeps the
# SKU it has; a wrong SKU gets compared with another product's price.
MIN_MATCH_SCORE = 75


@lru_cache(maxsize=None)
def words_of(text: str | None) -> list[str]:
    """The words of a title, set, type or variant, in one spelling."""
    text = unicodedata.normalize("NFKD", (text or "").lower())
    text = "".join(c for c in text if not unicodedata.combining(c))
    text = re.sub(r"['\u2019]", "", text)
    text = re.sub(r"[^a-z0-9]+", " ", text)
    for pattern, replacement in SPELLED_OUT:
        text = re.sub(pattern, replacement, text)
    return text.split()


def language_of(words) -> str:
    """The card language these words name: English unless they name another."""
    return next((LANGUAGE_WORDS[word] for word in words if word in LANGUAGE_WORDS), "English")


def names_pokemon_center(words: list[str]) -> bool:
    return any(pair == ("pokemon", "center") for pair in zip(words, words[1:]))


@lru_cache(maxsize=None)
def is_same_word(a: str, b: str) -> bool:
    """Whether two words are equal, or one is a longer word with a typo."""
    return a == b or (len(a) >= 5 and len(b) >= 5 and SequenceMatcher(None, a, b).ratio() >= 0.85)


def has_word(word: str, words) -> bool:
    return word in words or any(is_same_word(word, other) for other in words)


def is_plain_word(word: str) -> bool:
    return word in NOISE_WORDS or word in LANGUAGE_WORDS or re.fullmatch(r"(19|20)\d\d", word) is not None


def meaningful(words) -> list[str]:
    return [word for word in words if not is_plain_word(word)]


def phrase_position(phrase: list[str], words: list[str]) -> int | None:
    """Where `phrase` starts in `words`, or None when it is not there in one piece."""
    for i in range(len(words) - len(phrase) + 1):
        if words[i:i + len(phrase)] == phrase:
            return i
    return None


def load_sku_mapping(filepath: str) -> list[dict]:
    """Load SKU mapping from CSV."""
    mapping = []
    with open(filepath, 'r', encoding='utf-8') as f:
        reader = csv.DictReader(f)
        for row in reader:
            mapping.append({
                'product_id': row['Product ID'],
                'sku': row['SKU'],
                'generation': row['Generation'],
                'set_code': row['Set Code'],
                'set_name': row['Set Name'],
                'product_type': row['Product Type'],
                'variant': row.get('Variant', ''),
                'shopify_handle': row.get('Shopify Handle (suggested)', ''),
            })
    return mapping


def load_shopify_export(filepath: str) -> tuple[list[str], list[list[str]]]:
    """Load Shopify export CSV."""
    with open(filepath, 'r', encoding='utf-8') as f:
        reader = csv.reader(f)
        header = next(reader)
        rows = list(reader)
    return header, rows


def match_score(shopify_product: dict, sku_entry: dict) -> float | None:
    """
    How well a listing fits one SKU, up to 100, or None when it cannot be that
    product.

    The listing must be in the SKU's language, agree on "Pokemon Center", and
    name the SKU's set and every word of its product type: a Booster Box and an
    Elite Trainer Box of one set are never close. After that, points come off
    for a variant the listing does not name and for title words the SKU does
    not explain.
    """
    title = words_of(shopify_product["title"])
    listing = title + words_of(shopify_product["tags"])
    set_words = words_of(sku_entry["set_name"])
    type_words = words_of(sku_entry["product_type"])
    variant_words = words_of(sku_entry["variant"])
    generation_words = words_of(sku_entry["generation"])

    if language_of(listing) != language_of(variant_words):
        return None
    # The catalogue has "Pokemon Center" in the product type; a mapping can
    # also carry it as the variant.
    if names_pokemon_center(listing) != (
            names_pokemon_center(type_words) or names_pokemon_center(variant_words)):
        return None

    set_words = meaningful(set_words) or set_words
    type_words = meaningful(type_words)
    if not type_words:  # "Miscellaneous": only the variant, "Surprise Box", names the product
        type_words, variant_words = meaningful(variant_words), []
    # A typo is fine in "Destined Rivals", but "Evolution" is not the set "Evolutions".
    is_named = has_word if len(set_words) > 1 else lambda word, words: word in words
    if not set_words or not all(is_named(w, listing) for w in set_words):
        return None
    if not type_words or not all(w in listing for w in type_words):
        return None

    known = set_words + type_words + generation_words
    variant_words = [w for w in dict.fromkeys(meaningful(variant_words)) if w not in known]
    unexplained = [i for i, w in enumerate(title)
                   if not is_plain_word(w) and not has_word(w, known + variant_words)]

    score = 100.0
    if variant_words:
        # An old handle can still name the product a listing was copied from,
        # so it only counts when the title leaves nothing open.
        source = listing if unexplained else listing + words_of(shopify_product["handle"])
        named = sum(has_word(w, source) for w in variant_words)
        if named < len(variant_words) and unexplained:
            return None  # the listing names something else, like "Ice Rider" for "Shadow Rider"
        score -= 20 * (1 - named / len(variant_words))

    position = phrase_position(type_words, title)
    if position is None:
        score -= 5
        position = len(title)
    position = max(position, phrase_position(set_words, title) or 0)
    # An unknown word before the type or the set belongs to it and means another
    # product: "Sleeved Booster Pack", "Prismatic Evolutions". The same goes for
    # any unknown word next to a set named after its generation: in
    # "XY - Evolutions", "XY" is only the prefix.
    prefix_set = all(has_word(w, generation_words) for w in set_words)
    score -= 30 * sum(1 for i in unexplained if i < position or prefix_set)
    if not prefix_set:
        score -= min(20, 8 * sum(1 for i in unexplained if i >= position))
    return score


def best_matches(shopify_product: dict, sku_mapping: list[dict]) -> list[dict]:
    """The best fitting SKUs: one, none, or several that fit equally well."""
    best, best_score = [], MIN_MATCH_SCORE
    for sku_entry in sku_mapping:
        score = match_score(shopify_product, sku_entry)
        if score is None or score < best_score:
            continue
        if score > best_score:
            best, best_score = [], score
        best.append({**sku_entry, "match_score": score})
    return best


def find_best_match(shopify_product: dict, sku_mapping: list[dict]) -> dict | None:
    """The SKU a listing belongs to, or None when none fits or several fit equally well."""
    best = best_matches(shopify_product, sku_mapping)
    return best[0] if len(best) == 1 else None


def process_shopify_export(shopify_path: str, sku_mapping_path: str) -> tuple[list, list, list]:
    """Process Shopify export and match with SKU mapping."""
    # Load data
    sku_mapping = load_sku_mapping(sku_mapping_path)
    header, rows = load_shopify_export(shopify_path)

    # Find column indices
    handle_idx = header.index('Handle')
    title_idx = header.index('Title')
    tags_idx = header.index('Tags')
    sku_idx = header.index('Variant SKU')

    matched = []
    unmatched = []
    updated_rows = [header]  # Start with header

    for row in rows:
        handle = row[handle_idx]
        title = row[title_idx]
        tags = row[tags_idx] if tags_idx < len(row) else ''

        # New product (has title) or continuation (same handle, no title)
        if title:  # Main product row
            shopify_product = {
                'handle': handle,
                'title': title,
                'tags': tags,
                'current_sku': row[sku_idx] if sku_idx < len(row) else '',
            }
            fits = best_matches(shopify_product, sku_mapping)
            current_match = fits[0] if len(fits) == 1 else None

            if current_match:
                matched.append({
                    'shopify': shopify_product,
                    'match': current_match,
                })
                # Update SKU in row
                new_row = row.copy()
                if len(new_row) > sku_idx:
                    new_row[sku_idx] = current_match['sku']
                updated_rows.append(new_row)
            else:
                unmatched.append({**shopify_product, 'fits': [fit['sku'] for fit in fits]})
                updated_rows.append(row)
        else:
            # Image or variant row of the product above: left exactly as
            # exported (review N08). Stamping the parent's SKU on every variant
            # gave a multi-variant product duplicate SKUs, and the SKU-keyed
            # comparisons then kept only one of those rows.
            updated_rows.append(row)

    return matched, unmatched, updated_rows


def print_summary(matched: list, unmatched: list):
    """Print matching summary."""
    print("\n" + "=" * 80)
    print("SHOPIFY SKU MATCHING SUMMARY")
    print("=" * 80)
    print(f"Total matched:    {len(matched)}")
    print(f"Total unmatched:  {len(unmatched)}")
    print("=" * 80)

    if matched:
        print("\n✓ MATCHED PRODUCTS:")
        print("-" * 80)
        for m in matched[:15]:
            shop = m['shopify']
            match = m['match']
            old_sku = shop['current_sku'] or '(none)'
            print(f"  {shop['title'][:45]:45}")
            print(f"    Old SKU: {old_sku:20} → New SKU: {match['sku']}")
            print(f"    Match: {match['set_name']} {match['product_type']} (score: {match['match_score']:.1f})")
            print()

        if len(matched) > 15:
            print(f"  ... and {len(matched) - 15} more matched products")

    if unmatched:
        print("\n✗ UNMATCHED PRODUCTS:")
        print("-" * 80)
        for u in unmatched[:10]:
            print(f"  {u['title'][:60]}")
            print(f"    Handle: {u['handle'][:50]}")
            if u.get('fits'):
                print(f"    Fits more than one SKU: {', '.join(u['fits'])}. Name the variant in the title.")
            print()

        if len(unmatched) > 10:
            print(f"  ... and {len(unmatched) - 10} more unmatched products")

    print()


def save_updated_csv(rows: list, output_path: str):
    """Save updated CSV."""
    with open(output_path, 'w', newline='', encoding='utf-8') as f:
        writer = csv.writer(f)
        writer.writerows(rows)
    logger.info(f"Saved updated CSV to: {output_path}")


def main():
    parser = argparse.ArgumentParser(
        description="Update Shopify export with Pokéfin SKUs",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog=__doc__
    )
    parser.add_argument(
        "--shopify",
        default="products_export.csv",
        help="Path to Shopify products export CSV (default: products_export.csv)"
    )
    parser.add_argument(
        "--mapping",
        default="sku_mapping.csv",
        help="Path to SKU mapping CSV (default: sku_mapping.csv)"
    )
    parser.add_argument(
        "--apply",
        action="store_true",
        help="Generate updated CSV file"
    )
    parser.add_argument(
        "--output",
        default="products_import.csv",
        help="Output filename for updated CSV (default: products_import.csv)"
    )

    args = parser.parse_args()

    logger.info(f"Loading Shopify export: {args.shopify}")
    logger.info(f"Loading SKU mapping: {args.mapping}")

    matched, unmatched, updated_rows = process_shopify_export(args.shopify, args.mapping)

    print_summary(matched, unmatched)

    if args.apply:
        save_updated_csv(updated_rows, args.output)
        print(f"✓ Updated CSV saved to: {args.output}")
        print("  Upload this file to Shopify to update your product SKUs.")
    else:
        print("DRY RUN - No file generated. Use --apply to create the updated CSV.")


if __name__ == "__main__":
    main()
