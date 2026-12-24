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
# Shorthand, plurals and set numbers in listing titles, written out the way the
# catalogue does. Applied in this order to lower-case text without punctuation.
SPELLED_OUT = [
    (r"\betbs?\b", "elite trainer box"),
    (r"\bupcs?\b", "ultra premium collection"),
    (r"\b(pokemon|poke) ?cent(er|re)\b", "pokemon center"),
    (r"\bsv ?151\b", "151"),  # here the number is the set's name
    # Set numbers: "SV10", "SV8a", "SV 3.5", "Scarlet & Violet 8 - Surging Sparks".
    # A loose number is a quantity when boxes or packs follow: "SV 2 Booster Boxes".
    (r"\b(sv|swsh|sm|xy|me)\d{1,3}(pt5|[a-z])?\b", " "),
    (r"\b(sv|swsh|sm|xy|me) \d{1,3}(pt5)?\b(?! x\b)(?!.*\b(boxes|bundles|collections|booster packs)\b)", " "),
    (r"\b(scarlet (?:and )?violet|sword (?:and )?shield|sun (?:and )?moon|mega evolutions?) \d{1,2}(?:pt5)?\b"
     r"(?! (?:x|booster|elite|pokemon|ex|box|pack|bundle)\b)(?!.*\b(?:boxes|bundles|collections|booster packs)\b)", r"\1"),
    (r"\b(sv|s v|swsh|sm|me)\b", " "),
    (r"\bboxes\b", "box"),
    (r"\b(pack|bundle|collection|blister|tin)s\b", r"\1"),
    (r"\b(collection|bundle) box\b", r"\1"),
    (r"\b(x ?1|1 ?x|1 ?pcs?)\b", " "),  # one of them
    (r"\bcase fresh\b", " "),
]

# Words that say nothing about which product a listing is.
NOISE_WORDS = {
    "a", "and", "base", "brand", "card", "cards", "center", "edition", "english",
    "exclusive", "expansion", "factory", "game", "in", "miscellaneous", "new", "of", "official",
    "pokemon", "sealed", "series", "set", "tcg", "the", "trading", "with",
}

# Sales talk a listing title may add. Any other word that the SKU does not
# explain ("case", "lot", "x2", "empty", "acrylic", "plus", a second product)
# makes it a different product. A new harmless word costs one unmatched
# listing, which the summary names; a harmful one would cost a wrong price.
SELLING_WORDS = {
    "1", "25th", "anniversary", "at", "authentic", "available", "best", "bilingual", "buy", "by", "canada",
    "canadian", "collectible", "collectibles", "collectable", "collectables", "condition", "fast", "for",
    "free", "from", "genuine", "gift", "great", "guaranteed", "hand", "hot", "instock", "international",
    "local", "mint", "nintendo", "now", "on", "one", "oop", "order", "original", "our", "out", "pickup",
    "pokemontcg", "pre", "preorder", "price", "print", "ptcg", "quantity", "qty", "ready", "regular",
    "release", "released", "retail", "retired", "sale", "sell", "seller", "shipped", "shipping", "ship",
    "ships", "shop", "shrink", "shrinkwrapped", "single", "standard", "stock", "store", "to", "today",
    "tracked", "tracking", "unopened", "us", "usa", "version", "wrap", "wrapped", "your",
}

LANGUAGE_WORDS = {
    "english": "English", "en": "English", "eng": "English",
    "japanese": "Japanese", "japan": "Japanese", "jp": "Japanese", "jpn": "Japanese", "jap": "Japanese",
    "japonais": "Japanese",
    "korean": "Korean", "korea": "Korean", "kr": "Korean", "kor": "Korean", "coreen": "Korean",
    "chinese": "Chinese", "china": "Chinese", "cn": "Chinese", "chn": "Chinese", "chinois": "Chinese",
    "french": "French", "francais": "French", "francaise": "French", "fr": "French",
    "german": "German", "deutsch": "German", "allemand": "German",
    "italian": "Italian", "italiano": "Italian",
    "spanish": "Spanish", "espanol": "Spanish",
    "portuguese": "Portuguese", "portugues": "Portuguese",
    "dutch": "Dutch", "polish": "Polish", "russian": "Russian",
    "thai": "Thai", "indonesian": "Indonesian",
}

# How many packs one box holds. "36 packs" after "Booster Box" describes the
# box; any other number is a different quantity.
PACKS_INSIDE = {
    ("booster", "box"): {10, 18, 20, 24, 30, 36},
    ("elite", "trainer", "box"): {8, 9, 10, 11},
    ("booster", "bundle"): {6},
}

# Below this a listing is not given the SKU. An unmatched listing keeps the
# SKU it has; a wrong SKU gets compared with another product's price.
MIN_MATCH_SCORE = 75
# The set and type fit, but the SKU is for a variant the listing never names:
# "Mega Evolution Booster Box" against the Enhanced Booster Box. Reported only.
UNNAMED_VARIANT_SCORE = 60


@lru_cache(maxsize=None)
def words_of(text: str | None) -> list[str]:
    """The words of a title, set, type or variant, in one spelling."""
    text = unicodedata.normalize("NFKD", (text or "").lower())
    text = "".join(c for c in text if not unicodedata.combining(c))
    text = re.sub(r"['\u2019]", "", text)
    text = re.sub(r"(\d)\.5\b", r"\1pt5", text)
    text = text.replace("+", " plus ").replace("\u00d7", "x")
    text = re.sub(r"[^a-z0-9]+", " ", text)
    for pattern, replacement in SPELLED_OUT:
        text = re.sub(pattern, replacement, text)
    return text.split()


def language_of(words) -> str | None:
    """The card language these words name, or None. "French/English" is French."""
    named = [LANGUAGE_WORDS[word] for word in words if word in LANGUAGE_WORDS]
    return next((language for language in named if language != "English"), named[0] if named else None)


def names_pokemon_center(words: list[str]) -> bool:
    """Whether these words say Pokemon Center, also as "PC" on an Elite Trainer Box."""
    if any(pair == ("pokemon", "center") for pair in zip(words, words[1:])):
        return True
    return {"elite", "trainer"} <= set(words) and not {"pc", "pkc"}.isdisjoint(words)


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


def without_contents(title: list[str], type_words: list[str]) -> list[str]:
    """The title without what one such product holds, like "36 packs" or "10 cards per pack"."""
    is_pack = "pack" in type_words
    packs = set() if is_pack else PACKS_INSIDE.get(tuple(type_words), set(range(1, 25)))

    def drop_packs(found):
        return " " if int(found[1]) in packs else found[0]

    def drop_cards(found):
        return " " if not is_pack or int(found[1]) <= 11 else found[0]

    text = " ".join(title)
    text = re.sub(r"\b(\d+) ?cards?( (per|in each|each) (booster )?pack)?\b", drop_cards, text)
    text = re.sub(r"\b(\d+) ?(?:(?:booster )?pack|ct|count)\b", drop_packs, text)
    if type_words == ["booster", "box"]:
        text = re.sub(r"\bbox of (18|24|30|36)\b", "box", text)
        text = re.sub(r"\bdisplay\b", " ", text)  # another word for a booster box, but ten bundles
    return text.split()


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


def judge(shopify_product: dict, sku_entry: dict) -> tuple[float, list[str]] | None:
    """
    How a listing compares with one SKU: (score up to 100, title words the SKU
    does not explain), or None when it is plainly another product.

    The listing must be in the SKU's language, agree on "Pokemon Center", name
    the SKU's set, and have every word of the product type in its title: a
    Booster Box and an Elite Trainer Box of one set are never close.
    """
    title = words_of(shopify_product["title"])
    tags = words_of(shopify_product["tags"])
    listing = title + tags
    set_words = words_of(sku_entry["set_name"])
    type_words = words_of(sku_entry["product_type"])
    variant_words = words_of(sku_entry["variant"])

    language = language_of(title) or language_of(tags) or "English"
    if language != (language_of(variant_words) or "English"):
        return None
    # The catalogue has "Pokemon Center" in the product type; a mapping can
    # also carry it as the variant.
    is_center = names_pokemon_center(type_words) or names_pokemon_center(variant_words)
    if names_pokemon_center(listing) != is_center:
        return None

    set_words = meaningful(set_words) or set_words
    type_words = meaningful(type_words)
    if not type_words:  # "Miscellaneous": only the variant, "Surprise Box", names the product
        type_words, variant_words = meaningful(variant_words), []
    # A typo is fine in "Destined Rivals", but "Evolution" is not the set "Evolutions".
    is_named = has_word if len(set_words) > 1 else lambda word, words: word in words
    if not set_words or not all(is_named(w, listing) for w in set_words):
        return None
    if not type_words or not all(w in title for w in type_words):
        return None

    known = set_words + type_words + words_of(sku_entry["generation"]) + words_of(sku_entry["set_code"])
    if is_center:
        known += ["pc", "pkc"]
    variant_words = [w for w in dict.fromkeys(meaningful(variant_words)) if w not in known]
    unknown = [w for w in without_contents(title, type_words)
               if not is_plain_word(w) and w not in SELLING_WORDS and not has_word(w, known + variant_words)]

    if not variant_words:
        return 100.0, unknown
    # The title leaves nothing open here, so the handle may name the variant.
    # Next to an unknown word it may not: a copied listing keeps the old handle.
    source = listing if unknown else listing + words_of(shopify_product["handle"])
    named = sum(has_word(w, source) for w in variant_words)
    if not named:
        return UNNAMED_VARIANT_SCORE, unknown
    return 100.0 - 20 * (1 - named / len(variant_words)), unknown


def best_matches(shopify_product: dict, sku_mapping: list[dict]) -> list[dict]:
    """
    The best fitting SKUs: one, none, or several that fit equally well. A fit
    below MIN_MATCH_SCORE is only a hint for the summary.
    """
    best, best_score = [], 0
    for sku_entry in sku_mapping:
        score, unknown = judge(shopify_product, sku_entry) or (0, [])
        if not score or unknown or score < best_score:
            continue
        if score > best_score:
            best, best_score = [], score
        best.append({**sku_entry, "match_score": score})
    return best


def only_match(fits: list[dict]) -> dict | None:
    return fits[0] if len(fits) == 1 and fits[0]["match_score"] >= MIN_MATCH_SCORE else None


def find_best_match(shopify_product: dict, sku_mapping: list[dict]) -> dict | None:
    """The SKU a listing belongs to, or None when none fits or several fit equally well."""
    return only_match(best_matches(shopify_product, sku_mapping))


def why_unmatched(shopify_product: dict, fits: list[dict], sku_mapping: list[dict]) -> str | None:
    """One line on what kept this listing from getting a SKU, when there is a near fit."""
    if len(fits) > 1:
        return f"Fits more than one SKU: {', '.join(fit['sku'] for fit in fits)}. Name the variant in the title."
    if fits:
        return f"Could be {fits[0]['sku']}, but the title does not say {fits[0]['variant']}."
    near = [(len(result[1]), entry["sku"], result[1]) for entry in sku_mapping
            if (result := judge(shopify_product, entry)) and result[1]]
    if near:
        _, sku, unknown = min(near)
        return f"Not {sku}, because of: {', '.join(dict.fromkeys(unknown))}."
    return None


OPTION_COLUMNS = ("Option1 Value", "Option2 Value", "Option3 Value")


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
    option_idx = [header.index(name) for name in OPTION_COLUMNS if name in header]

    matched = []
    unmatched = []
    updated_rows = [header]  # Start with header

    for row in rows:
        handle = row[handle_idx]
        title = row[title_idx]
        tags = row[tags_idx] if tags_idx < len(row) else ''

        # New product (has title) or continuation (same handle, no title)
        if title:  # Main product row
            # The SKU on this row belongs to the first variant, so its options
            # ("Case of 6", "Japanese") are part of the name.
            options = [row[i] for i in option_idx if i < len(row) and row[i] not in ('', 'Default Title')]
            shopify_product = {
                'handle': handle,
                'title': ' - '.join([title, *options]),
                'tags': tags,
                'current_sku': row[sku_idx] if sku_idx < len(row) else '',
            }
            fits = best_matches(shopify_product, sku_mapping)
            current_match = only_match(fits)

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
                unmatched.append({**shopify_product, 'reason': why_unmatched(shopify_product, fits, sku_mapping)})
                updated_rows.append(row)
        else:
            # Image or variant row of the product above: left exactly as
            # exported (review N08). Stamping the parent's SKU on every variant
            # gave a multi-variant product duplicate SKUs, and the SKU-keyed
            # comparisons then kept only one of those rows.
            updated_rows.append(row)

    return matched, unmatched, updated_rows


def repeated_skus(rows: list) -> dict[str, list[str]]:
    """
    SKUs that more than one row of a Shopify file carries, with the titles.
    compare_prices.py keeps one price per SKU, so the others would drop out.
    """
    header, *rows = rows
    handle_idx, title_idx, sku_idx = (header.index(name) for name in ("Handle", "Title", "Variant SKU"))
    titles, used = {}, {}
    for row in rows:
        if row[title_idx]:
            titles[row[handle_idx]] = row[title_idx]
        sku = row[sku_idx].strip() if sku_idx < len(row) else ""
        if sku:
            used.setdefault(sku, []).append(titles.get(row[handle_idx]) or row[handle_idx])
    return {sku: names for sku, names in used.items() if len(names) > 1}


def print_summary(matched: list, unmatched: list, repeated: dict[str, list[str]] | None = None):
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
        for u in unmatched:
            print(f"  {u['title'][:60]}")
            print(f"    Handle: {u['handle'][:50]}")
            if u.get('reason'):
                print(f"    {u['reason']}")
            print()

    if repeated:
        print("\n⚠ SKUS ON MORE THAN ONE LISTING (compare_prices.py can only compare one of them):")
        print("-" * 80)
        for sku, titles in sorted(repeated.items()):
            print(f"  {sku}: {'; '.join(titles)}")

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

    print_summary(matched, unmatched, repeated_skus(updated_rows))

    if args.apply:
        save_updated_csv(updated_rows, args.output)
        print(f"✓ Updated CSV saved to: {args.output}")
        print("  Upload this file to Shopify to update your product SKUs.")
    else:
        print("DRY RUN - No file generated. Use --apply to create the updated CSV.")


if __name__ == "__main__":
    main()
