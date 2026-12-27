#!/usr/bin/env python3
"""
Tests for the Shopify helpers: generate_skus.py, update_shopify_skus.py and
compare_prices.py.

Run with: python -m pytest tests/test_shopify_tools.py -v
"""
import csv
import os
import random
import re
import sys
from unittest.mock import MagicMock, patch

import pytest

# Mock external dependencies before importing the scripts
sys.modules['secretsFile'] = MagicMock()
sys.modules['secretsFile'].SUPABASE_URL = 'https://test.supabase.co'
sys.modules['secretsFile'].SUPABASE_KEY = 'test-key'

import compare_prices  # noqa: E402
import generate_skus  # noqa: E402
import secrets_loader  # noqa: E402
import update_shopify_skus  # noqa: E402

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


# --------------------------------------------------------------------------- #
# generate_skus.py
# --------------------------------------------------------------------------- #
def product(pid, sku=None, variant=None, code="DRI", active=True):
    return {"id": pid, "sku": sku, "variant": variant, "active": active,
            "sets": {"id": code, "code": code, "name": "Destined Rivals",
                     "generations": {"id": 1, "name": "Scarlet & Violet"}},
            "product_types": {"id": 6, "name": "premium_collection", "label": "Premium Collection"}}


def skus(products):
    return {r["id"]: r["new_sku"] for r in generate_skus.generate_all_skus(products)}


class TestGenerateSkus:
    def test_a_second_run_changes_nothing_whatever_the_row_order(self):
        first = skus([product(344), product(369)])
        assert first == {344: "SV-DRI-PC", 369: "SV-DRI-PC-2"}
        stored = [product(pid, sku=sku) for pid, sku in first.items()]
        for _ in range(5):
            random.shuffle(stored)
            assert skus(stored) == first

    def test_a_renamed_product_frees_nothing_for_the_others(self):
        rows = [product(344, sku="SV-DRI-PC", variant="Pokemon Center"), product(369, sku="SV-DRI-PC-2")]
        assert skus(rows) == {344: "SV-DRI-PC-PC", 369: "SV-DRI-PC-2"}

    def test_a_sku_in_use_is_never_handed_out(self):
        result = skus([product(1), product(2, sku="SV-DRI-PC"), product(3, sku="OLD-SKU")])
        assert result == {1: "SV-DRI-PC-2", 2: "SV-DRI-PC", 3: "SV-DRI-PC-3"}

    def test_products_are_read_in_id_order_and_in_pages(self):
        with patch.object(generate_skus, "supabase") as sb:
            order = sb.table.return_value.select.return_value.order
            order.return_value.range.return_value.execute.side_effect = [
                MagicMock(data=[product(1), product(2)]), MagicMock(data=[product(3)])]
            assert [p["id"] for p in generate_skus.fetch_all_products(page_size=2)] == [1, 2, 3]
        order.assert_called_with("id")

    def test_a_sku_that_could_not_be_stored_fails_the_run(self):
        with patch.object(generate_skus, "fetch_all_products", return_value=[product(1)]), \
             patch.object(generate_skus, "apply_skus", return_value=(0, 1)), \
             patch.object(sys, "argv", ["generate_skus.py", "--apply"]), pytest.raises(SystemExit) as info:
            generate_skus.main()
        assert info.value.code

    def test_a_type_without_a_label_goes_by_its_name(self, tmp_path, capsys):
        """product_types.label may be empty; the export stopped there with a file cut in half."""
        gift_box = [{**product(pid), "product_types": {"id": 7, "name": "gift_box", "label": None}} for pid in (2, 3)]
        rows = [product(1), *gift_box, product(4, code="BLK")]
        out = tmp_path / "map.csv"
        generate_skus.export_to_csv(generate_skus.generate_all_skus(rows), str(out))
        exported = list(csv.DictReader(open(out)))
        assert [row["Product Type"] for row in exported] == ["Premium Collection", "gift_box", "gift_box",
                                                             "Premium Collection"]
        assert exported[1]["Shopify Handle (suggested)"] == "pokemon-tcg-destined-rivals-gift_box"
        with patch.object(generate_skus, "fetch_all_products", return_value=rows), \
             patch.object(sys, "argv", ["generate_skus.py"]):
            generate_skus.main()
        assert "products 2, 3 are all Destined Rivals gift_box." in capsys.readouterr().out

    @pytest.mark.parametrize("apply", [False, True])
    def test_a_replaced_sku_is_printed_with_the_new_one(self, capsys, apply):
        """The old SKU is free from then on, so a shop that keeps it is compared with another product later."""
        rows = [product(340, sku="SV-DRI-PC", variant="Ogerpon ex"), product(341), product(342, sku="SV-DRI-PC-2"),
                product(343, sku="OLD", variant="Tin")]
        stored = MagicMock()
        stored.table.return_value.update.return_value.eq.side_effect = (
            lambda _, pid: MagicMock(**{"execute.side_effect": TimeoutError() if pid == 343 else None}))
        with patch.object(generate_skus, "fetch_all_products", return_value=rows), \
             patch.object(generate_skus, "supabase", stored), \
             patch.object(sys, "argv", ["generate_skus.py", *(["--apply"] if apply else [])]):
            if apply:
                with pytest.raises(SystemExit):  # 343 was not stored
                    generate_skus.main()
            else:
                generate_skus.main()
        out = capsys.readouterr().out
        assert "old SKU SV-DRI-PC, new SKU SV-DRI-PC-OGEEX: Destined Rivals Premium Collection (Ogerpon ex)" in out
        assert "in your shop too" in out
        assert ("1 SKU(s) were replaced" if apply else "2 SKU(s) would be replaced") in out
        assert ("old SKU OLD" in out) is not apply

    def test_nothing_is_said_about_the_shop_when_no_sku_is_replaced(self, capsys):
        with patch.object(generate_skus, "fetch_all_products", return_value=[product(1, sku="SV-DRI-PC"), product(2)]), \
             patch.object(sys, "argv", ["generate_skus.py"]):
            generate_skus.main()
        assert "replaced" not in capsys.readouterr().out

    def test_twins_are_named(self):
        rows = [product(344), product(369), product(370, variant="Tin"), product(371, active=False)]
        assert [[p["id"] for p in group] for group in generate_skus.find_twins(rows)] == [[344, 369]]


# --------------------------------------------------------------------------- #
# update_shopify_skus.py
# --------------------------------------------------------------------------- #
def mapping(sku, variant="", product_type="Booster Box", set_name="Black Bolt", generation="Scarlet & Violet"):
    return {"product_id": "1", "sku": sku, "generation": generation, "set_code": "BLK", "set_name": set_name,
            "product_type": product_type, "variant": variant, "shopify_handle": ""}


def match(title, *entries, tags="", handle=""):
    found = update_shopify_skus.find_best_match({"title": title, "tags": tags, "handle": handle}, list(entries))
    return found and found["sku"]


# One of each naming pattern in the catalogue: (generation, set, type, variant).
ETB, CENTER = "Elite Trainer Box", "Pokemon Center Exclusive Elite Trainer Box"
SV, SWSH, MEGA = "Scarlet & Violet", "Sword & Shield", "Mega Evolutions"
CATALOGUE = [
    (SV, "Scarlet & Violet", "Booster Box", ""), (SV, "Scarlet & Violet", ETB, "Miraidon"),
    (SV, "Scarlet & Violet", ETB, "Koraidon"), (SV, "Scarlet & Violet", "Booster Bundle", ""),
    (SV, "151", "Booster Bundle", ""), (SV, "151", ETB, ""), (SV, "151", CENTER, ""), (SV, "151", "ex Box", "Zapdos"),
    (SV, "151", "Premium Collection", "Blooming Waters"),
    (SV, "Paradox Rift", "Booster Box", ""), (SV, "Paradox Rift", ETB, "Roaring Moon"),
    (SV, "Paradox Rift", ETB, "Iron Valiant"), (SV, "Paradox Rift", CENTER, "Roaring Moon"),
    (SV, "Paradox Rift", CENTER, "Iron Valiant"),
    (SV, "Temporal Forces", "Booster Box", ""), (SV, "Temporal Forces", ETB, "Iron Leaves"),
    (SV, "Temporal Forces", ETB, "Walking Wake"),
    (SV, "Destined Rivals", "Booster Box", ""), (SV, "Destined Rivals", "Booster Bundle", ""),
    (SV, "Destined Rivals", "Booster Pack", ""), (SV, "Destined Rivals", "Sleeved Booster Pack", ""),
    (SV, "Destined Rivals", ETB, ""), (SV, "Destined Rivals", CENTER, ""),
    (SV, "Destined Rivals", "3-Pack Blister", "Kangaskhan"),
    (SV, "Prismatic Evolutions", ETB, ""), (SV, "Prismatic Evolutions", "Booster Bundle", ""),
    (SV, "Prismatic Evolutions", "Miscellaneous", "Surprise Box"),
    (SV, "Prismatic Evolutions", "Miscellaneous", "Costco 8-Pack"),
    (SV, "Prismatic Evolutions", "Binder Collection", "Binder"),
    (SWSH, "Sword & Shield", ETB, "Zacian"), (SWSH, "Sword & Shield", ETB, "Zamazenta"),
    (SWSH, "Chilling Reign", "Booster Box", ""), (SWSH, "Chilling Reign", ETB, "Ice Rider Calyrex"),
    (SWSH, "Chilling Reign", ETB, "Shadow Rider Calyrex"),
    (SWSH, "Astral Radiance", ETB, ""), (SWSH, "Astral Radiance", "Premium Collection", "Darkrai VSTAR"),
    (SWSH, "Vivid Voltage", ETB, ""), (SWSH, "Vivid Voltage", ETB, "ETB Plus Zacian"),
    (SWSH, "Celebrations", ETB, ""), (SWSH, "Pokemon GO", ETB, ""), (SWSH, "Champion's Path", ETB, ""),
    ("XY", "XY", "Booster Box", ""), ("XY", "XY", ETB, "Xerneas"), ("XY", "XY", ETB, "Yveltal"),
    ("XY", "Evolutions", "Booster Box", ""), ("XY", "Evolutions", ETB, "Mega Charizard Y"),
    ("XY", "BREAKthrough", ETB, "Mewtwo X"), ("XY", "BREAKthrough", ETB, "Mewtwo Y"),
    ("XY", "Generations", "Super-Premium Collection", "Mew & Mewtwo"),
    (MEGA, "Mega Evolution", "Booster Box", ""), (MEGA, "Mega Evolution", "Booster Box", "Enhanced Booster Box"),
    (MEGA, "Mega Evolution", ETB, "Mega Lucario"), (MEGA, "Mega Evolution", ETB, "Mega Gardevoir"),
    (MEGA, "Phantasmal Flames", "Booster Box", ""), (MEGA, "30th Celebration", ETB, ""),
    (MEGA, "30th Celebration", "Ultra-Premium Collection", "Day"),
    (MEGA, "30th Celebration", "Ultra-Premium Collection", "Night"),
]


def catalogue_mapping():
    return [mapping(" | ".join(entry), variant=entry[3], product_type=entry[2], set_name=entry[1],
                    generation=entry[0]) for entry in CATALOGUE]


def in_parentheses(generation, set_name, product_type, variant):
    return f"{set_name} {product_type}" + (f" ({variant})" if variant else "")


def with_generation(generation, set_name, product_type, variant):
    return f"{generation} - {set_name} {product_type}" + (f" - {variant}" if variant else "")


def store_style(generation, set_name, product_type, variant):
    short = product_type.replace("Pokemon Center Exclusive", "Pok\u00e9mon Center").replace(ETB, "ETB")
    return (f"Pok\u00e9mon TCG: {generation} \u2013 {set_name} {short}"
            + (f" [{variant}]" if variant else "") + " (Sealed, English)")


def variant_first(generation, set_name, product_type, variant):
    return f"{variant} {product_type} - {set_name}".strip()


class TestUpdateShopifySkus:
    def test_the_letters_of_the_set_numbers_are_those_of_the_website(self):
        with open(os.path.join(os.path.dirname(__file__), "..", "frontend", "app", "lib", "eraNumber.ts")) as file:
            listed = re.search(r"const ERA_PREFIXES = \[(.*?)\];", file.read(), re.DOTALL).group(1)
        assert set(re.findall(r'"(\w+)"', listed)) == set(update_shopify_skus.ERA_PREFIXES)

    def test_languages_never_mix(self):
        english, japanese = mapping("BLK-BB"), mapping("BLK-BB-JP", "Japanese")
        assert match("Japanese - Black Bolt Booster Box", english) is None
        assert match("Japanese - Black Bolt Booster Box", english, japanese) == "BLK-BB-JP"
        assert match("Black Bolt Booster Box", japanese) is None

    def test_a_standard_box_does_not_take_a_pokemon_center_sku(self):
        plain = mapping("BLK-ETB", product_type="Elite Trainer Box")
        center = mapping("BLK-ETB-PC", "Pokemon Center", "Elite Trainer Box")
        assert match("Black Bolt Elite Trainer Box", center, plain) == "BLK-ETB"

    @pytest.mark.parametrize("title_of", [in_parentheses, with_generation, store_style, variant_first])
    def test_every_product_is_found_by_its_own_name(self, title_of):
        entries = catalogue_mapping()
        titles = {" | ".join(entry): title_of(*entry) for entry in CATALOGUE}
        assert {sku: match(title, *entries, handle=title.lower().replace(" ", "-"))
                for sku, title in titles.items()} == {sku: sku for sku in titles}

    @pytest.mark.parametrize("title_of", [with_generation, store_style, variant_first])
    def test_a_product_that_is_not_in_the_mapping_takes_no_other_products_sku(self, title_of):
        entries = catalogue_mapping()
        found = {}
        for entry in CATALOGUE:
            sku = match(title_of(*entry), *[e for e in entries if e["sku"] != " | ".join(entry)])
            if sku:
                found[entry] = tuple(sku.split(" | "))
        # What is left: a set and type with only one SKU, where the title or the
        # mapping has extra words. Those can be sales text, so they still match.
        assert all(entry[:3] == other[:3] for entry, other in found.items()), found
        assert len(found) <= 4, found

    def test_named_variants_do_not_take_the_booster_box_sku(self):
        entries = [mapping("BB"), mapping("ETB-RM", "Roaring Moon", ETB), mapping("ETB-IV", "Iron Valiant", ETB)]
        assert match("Black Bolt Elite Trainer Box (Roaring Moon)", *entries) == "ETB-RM"
        assert match("Black Bolt ETB - Iron Valiant", *entries) == "ETB-IV"
        assert match("Black Bolt Booster Box", *entries) == "BB"

    def test_pokemon_center_is_part_of_the_type(self):
        entries = [mapping("BB"), mapping("ETB", product_type=ETB), mapping("PC", product_type=CENTER)]
        assert match("Scarlet & Violet - Black Bolt Pokemon Center Exclusive Elite Trainer Box", *entries) == "PC"
        assert match("Black Bolt Elite Trainer Box", *entries) == "ETB"
        assert match("Black Bolt Pok\u00e9mon Center ETB", *entries[:2]) is None

    def test_the_variant_can_come_from_the_tags_or_the_handle(self):
        entries = [mapping("RM", "Roaring Moon", ETB), mapping("IV", "Iron Valiant", ETB)]
        assert match("Black Bolt ETB", *entries, tags="sealed, Iron Valiant") == "IV"
        assert match("Black Bolt ETB", *entries, handle="black-bolt-etb-roaring-moon") == "RM"
        # A copied listing keeps the handle of the original.
        assert match("Black Bolt ETB (Iron Valiant)", *entries, handle="copy-of-black-bolt-etb-roaring-moon") == "IV"
        assert match("Black Bolt ETB (Iron Valiant)", entries[0], handle="copy-of-black-bolt-etb-roaring-moon") is None

    @pytest.mark.parametrize("title", [
        "SV10: Destined Rivals Booster Box", "Destined Rivals Booster Boxes - 36 Packs", "Destined Rival Booster Box",
        "NEW! 2025 Pokemon SV Destined Rivals Booster Box", "Destined Rivals Booster Box - Free Shipping in Canada",
    ])
    def test_ordinary_title_differences_still_match(self, title):
        assert match(title, *catalogue_mapping()) == f"{SV} | Destined Rivals | Booster Box | "

    @pytest.mark.parametrize("title", [
        "Destined Rivals Booster Box Case", "Destined Rivals Booster Box Case (6 Boxes)",
        "Destined Rivals Booster Box (Half Case)", "Destined Rivals Elite Trainer Box Case (10 ETBs)",
        "Destined Rivals Booster Pack Lot of 10", "Destined Rivals Booster Box x2", "2x Destined Rivals Booster Box",
        "Destined Rivals 2 Booster Boxes", "Destined Rivals Booster Box \u00d7 3", "Destined Rivals Booster Box 72 Packs",
        "Destined Rivals Booster Pack - 36 Packs", "Destined Rivals Booster Box + Elite Trainer Box",
        "Destined Rivals Booster Box and Elite Trainer Box", "Destined Rivals Elite Trainer Box Plus",
        "Destined Rivals Booster Box Combo", "Destined Rivals Booster Box Acrylic Case",
        "Destined Rivals ETB Protector", "Empty Destined Rivals Booster Box", "Destined Rivals Booster Box Break",
        "Destined Rivals Booster Bundle Display",
    ])
    def test_another_quantity_or_product_takes_no_sku(self, title):
        assert match(title, *catalogue_mapping()) is None

    @pytest.mark.parametrize("title", [
        "Destined Rivals ETB / Pokemon Center ETB", "Destined Rivals ETB / Pokemon Center ETB - ETB",
        "Destined Rivals Pokemon Center ETB & ETB", "Destined Rivals ETB or Pok\u00e9mon Center Elite Trainer Box",
        "Destined Rivals Elite Trainer Box, Pokemon Center Elite Trainer Box", "Destined Rivals ETB and PC ETB",
        "Destined Rivals Booster Box / Booster Bundle",
    ])
    def test_a_title_that_offers_two_products_takes_neither_sku(self, title):
        assert match(title, *catalogue_mapping()) is None

    @pytest.mark.parametrize("title,expected", [
        ("Destined Rivals ETB / Elite Trainer Box", f"{SV} | Destined Rivals | {ETB} | "),
        ("Destined Rivals ETB - Pokemon Center ETB", f"{SV} | Destined Rivals | {CENTER} | "),
        ("Destined Rivals Elite Trainer Box, Pokemon Center", f"{SV} | Destined Rivals | {CENTER} | "),
        ("Scarlet & Violet / Destined Rivals / Booster Box", f"{SV} | Destined Rivals | Booster Box | "),
        ("Destined Rivals Booster Box / 36 Booster Packs", f"{SV} | Destined Rivals | Booster Box | "),
    ])
    def test_a_slash_alone_does_not_make_two_products(self, title, expected):
        assert match(title, *catalogue_mapping()) == expected

    def test_the_reason_says_that_a_title_offers_two_products(self):
        listing = {"title": "Destined Rivals ETB / Pokemon Center ETB", "tags": "", "handle": ""}
        entries = catalogue_mapping()
        fits = update_shopify_skus.best_matches(listing, entries)
        assert "names more than one product" in update_shopify_skus.why_unmatched(listing, fits, entries)

    @pytest.mark.parametrize("quantity", [
        "10 Count", "(10ct)", "10 ct", "10-Pack", "10 Pack", "6 Pack", "2 Pack", "3-Pack", "12 ct", "Case of 10",
        "10 Booster Packs Lot",
    ])
    def test_a_quantity_takes_no_sku_whatever_the_product(self, quantity):
        entries = catalogue_mapping()
        found = {title: match(f"{title} {quantity}", *entries) for title in (in_parentheses(*e) for e in CATALOGUE)}
        assert {title: sku for title, sku in found.items() if sku} == {}

    @pytest.mark.parametrize("title", [
        "Destined Rivals Booster Box (10 packs)", "Destined Rivals Booster Box - 18 Packs",
        "Destined Rivals Booster Box (Box of 18)", "Destined Rivals Booster Box 30 Packs",
        "Prismatic Evolutions Binder Collection (Binder) - 5 Packs", "Destined Rivals Booster Bundle (10 Packs)",
    ])
    def test_a_wrong_number_of_packs_takes_no_sku(self, title):
        assert match(title, *catalogue_mapping()) is None

    @pytest.mark.parametrize("title, expected", [
        ("Destined Rivals Booster Box (36ct)", "Booster Box | "), ("Destined Rivals Booster Box - 36 Count", "Booster Box | "),
        ("Destined Rivals 36-Pack Booster Box", "Booster Box | "), ("Destined Rivals Booster Box of 36", "Booster Box | "),
        ("Destined Rivals Booster Box - 36 Packs per Box, 10 Cards per Pack", "Booster Box | "),
        ("Destined Rivals Elite Trainer Box (9 Booster Packs)", f"{ETB} | "),
        ("Destined Rivals ETB 9 packs", f"{ETB} | "), ("Destined Rivals Booster Bundle - 6 Packs", "Booster Bundle | "),
    ])
    def test_what_one_box_holds_is_not_a_quantity(self, title, expected):
        assert match(title, *catalogue_mapping()) == f"{SV} | Destined Rivals | {expected}"

    def test_the_reason_names_the_closest_product(self):
        listing = {"title": "Destined Rivals Booster Bundle (6-Pack)", "tags": "", "handle": ""}
        why = update_shopify_skus.why_unmatched(listing, [], catalogue_mapping())
        assert why == f"Not {SV} | Destined Rivals | Booster Bundle | , because of: 6, pack."

    def test_a_collection_may_say_how_many_booster_packs_it_holds(self):
        found = match("Prismatic Evolutions Binder Collection - 5 Booster Packs", *catalogue_mapping(),
                      handle="prismatic-evolutions-binder-collection")
        assert found == f"{SV} | Prismatic Evolutions | Binder Collection | Binder"

    def test_a_japanese_box_holds_fewer_packs(self):
        japanese = mapping("JP", "Japanese")
        for packs in ("30 Packs", "(10 packs)", "20 Booster Packs", "30ct"):
            assert match(f"Japanese Black Bolt Booster Box {packs}", japanese) == "JP"
        for packs in ("36 Packs", "10 Pack", "12 ct", "20 count"):
            assert match(f"Japanese Black Bolt Booster Box {packs}", japanese) is None

    @pytest.mark.parametrize("title, number", [
        ("Pokemon Scarlet & Violet SV08 Booster Box", "08"), ("Scarlet & Violet (SV09) Booster Box - 36 packs", "09"),
        ("Pokemon Scarlet & Violet SV8.5 Booster Bundle", "8.5"), ("Scarlet & Violet 8 Sealed Booster Box", "8"),
        ("Scarlet & Violet SV 8 Booster Box", "8"), ("Pokemon TCG Sword & Shield SWSH7 ETB Zacian", "7"),
        ("Pokemon XY XY12 Booster Box", "12"), ("XY12 Booster Box", "12"), ("Mega Evolution ME02 ETB Mega Lucario", "02"),
    ])
    def test_a_base_set_does_not_take_a_later_set_that_is_only_numbered(self, title, number):
        entries = catalogue_mapping()
        listing = {"title": title, "tags": "", "handle": ""}
        assert match(title, *entries) is None
        assert f"because of: set number {number}." in update_shopify_skus.why_unmatched(listing, [], entries)

    def test_a_set_number_in_the_tags_counts_too(self):
        assert match("Scarlet & Violet Booster Box", *catalogue_mapping(), tags="sealed, SV08") is None

    @pytest.mark.parametrize("title, set_name", [
        ("SV01 Scarlet & Violet Booster Box", "Scarlet & Violet"), ("Scarlet & Violet SV1 Booster Box", "Scarlet & Violet"),
        ("Scarlet & Violet 1 - Scarlet & Violet Booster Box", "Scarlet & Violet"),
        ("SV10 Destined Rivals Booster Box", "Destined Rivals"), ("SV4 Paradox Rift Booster Box", "Paradox Rift"),
        ("Scarlet & Violet 10: Destined Rivals Booster Box", "Destined Rivals"),
    ])
    def test_a_set_number_next_to_the_set_name_still_matches(self, title, set_name):
        assert match(title, *catalogue_mapping()) == f"{SV} | {set_name} | Booster Box | "

    @pytest.mark.parametrize("title", [
        "Destined Rivals Elite Trainer Box (Pokemon Centre)", "Destined Rivals ETB - Pok\u00e9mon Centre Exclusive",
        "Destined Rivals PokemonCenter ETB", "Destined Rivals Elite Trainer Box (PC)", "Destined Rivals PKC ETB",
    ])
    def test_pokemon_center_in_every_spelling(self, title):
        assert match(title, *catalogue_mapping()) == f"{SV} | Destined Rivals | {CENTER} | "

    @pytest.mark.parametrize("word", [
        "French", "Fran\u00e7ais", "- German", "(Italian)", "Spanish", "Portuguese", "JP", "JPN", "KR", "CN",
        "English/French",
    ])
    def test_another_language_takes_no_english_sku(self, word):
        assert match(f"Destined Rivals Booster Box {word}", *catalogue_mapping()) is None

    @pytest.mark.parametrize("title, expected", [
        ("SV151 Booster Bundle", "Booster Bundle"), ("Pokemon SV 151 Elite Trainer Box", ETB),
        ("SV 151 ETB", ETB), ("SV3.5 151 Booster Bundle", "Booster Bundle"),
        ("Pokemon Scarlet & Violet 3.5: 151 ETB", ETB),
    ])
    def test_the_set_named_151(self, title, expected):
        assert match(title, *catalogue_mapping()) == f"{SV} | 151 | {expected} | "

    def test_the_only_sku_of_a_type_is_not_given_when_its_variant_is_missing(self):
        enhanced = mapping("ENH", "Enhanced Booster Box", set_name="Mega Evolution", generation=MEGA)
        assert match("Mega Evolution Booster Box", enhanced) is None
        assert match("Mega Evolution Enhanced Booster Box", enhanced) == "ENH"

    def _export(self, tmp_path, header, *rows):
        export, skus_csv = tmp_path / "export.csv", tmp_path / "skus.csv"
        with open(export, "w", newline="") as f:
            csv.writer(f).writerows([header, *rows])
        with open(skus_csv, "w", newline="") as f:
            csv.writer(f).writerows([
                ["Product ID", "SKU", "Generation", "Set Code", "Set Name", "Product Type", "Variant",
                 "Shopify Handle (suggested)"],
                ["1", "BLK-BB", SV, "BLK", "Black Bolt", "Booster Box", "", ""],
                ["2", "ENH", MEGA, "MEG", "Mega Evolution", "Booster Box", "Enhanced Booster Box", ""],
            ])
        return update_shopify_skus.process_shopify_export(str(export), str(skus_csv))

    def test_a_case_keeps_its_own_sku_and_the_summary_says_why(self, tmp_path, capsys):
        matched, unmatched, rows = self._export(
            tmp_path, ["Handle", "Title", "Tags", "Variant SKU"],
            ["bb", "Black Bolt Booster Box", "", "OLD"], ["case", "Black Bolt Booster Box Case (6 Boxes)", "", "CASE-6"],
            ["meg", "Mega Evolution Booster Box", "", "MEG-BB"])
        assert [row[3] for row in rows[1:]] == ["BLK-BB", "CASE-6", "MEG-BB"]
        update_shopify_skus.print_summary(matched, unmatched, update_shopify_skus.repeated_skus(rows))
        out = capsys.readouterr().out
        assert "Not BLK-BB, because of: case, 6." in out
        assert "Could be ENH, but the title does not say Enhanced Booster Box." in out
        assert "MORE THAN ONE LISTING" not in out
        assert "SKU: CASE-6" in out

    def test_a_listing_with_another_products_sku_is_named(self, tmp_path, capsys):
        """The SKUs the old version gave to cases, and to every variant of a listing."""
        rows = [["Handle", "Title", "Tags", "Option1 Value", "Variant SKU"],
                ["case", "Black Bolt Booster Box Case of 6", "", "Default Title", "BLK-BB"],
                ["own", "Black Bolt Booster Box Case of 4", "", "Default Title", "CASE-4"],
                ["meg", "Mega Evolution Booster Box", "", "Default Title", "ENH"],
                ["bb", "Black Bolt Booster Box", "", "Single box", ""], ["bb", "", "", "Case of 2", "BLK-BB"],
                ["bb", "", "", "", ""],
                ["b2", "Mega Evolution", "", "Enhanced Booster Box", ""], ["b2", "", "", "Enhanced Booster Box 36 packs", "ENH"]]
        self._export(tmp_path, *rows)
        with patch.object(sys, "argv", ["update_shopify_skus.py", "--apply", "--shopify", str(tmp_path / "export.csv"),
                                        "--mapping", str(tmp_path / "skus.csv"), "--output", str(tmp_path / "out.csv")]):
            update_shopify_skus.main()
        out = capsys.readouterr().out
        warning = out.split("MAY BELONG TO ANOTHER PRODUCT")[1].split("MORE THAN ONE LISTING")[0]
        named = [line.strip() for line in warning.splitlines() if " has " in line]
        assert named == ["Black Bolt Booster Box Case of 6 has BLK-BB", "Mega Evolution Booster Box has ENH",
                         "Black Bolt Booster Box - Case of 2 has BLK-BB"]
        assert "Not BLK-BB, because of: case, 6." in warning
        # The SKU can be right after all, so the file keeps it.
        assert [row[4] for row in csv.reader(open(tmp_path / "out.csv"))][1] == "BLK-BB"

    def test_nothing_is_said_when_every_sku_fits(self, tmp_path, capsys):
        matched, unmatched, rows = self._export(
            tmp_path, ["Handle", "Title", "Tags", "Variant SKU"], ["bb", "Black Bolt Booster Box", "", "OLD"],
            ["case", "Black Bolt Booster Box Case", "", ""])
        assert update_shopify_skus.doubtful_skus(rows, update_shopify_skus.load_sku_mapping(str(tmp_path / "skus.csv"))) == []
        update_shopify_skus.print_summary(matched, unmatched)
        assert "ANOTHER PRODUCT" not in capsys.readouterr().out

    def test_a_first_option_is_part_of_the_name(self, tmp_path):
        _, _, rows = self._export(
            tmp_path, ["Handle", "Title", "Tags", "Option1 Value", "Variant SKU"],
            ["bb", "Black Bolt Booster Box", "", "Case of 6", "CASE-6"], ["bb", "", "", "Single box", "ONE"],
            ["b2", "Black Bolt Booster Box", "", "Default Title", "OLD"])
        assert [row[4] for row in rows[1:]] == ["CASE-6", "ONE", "BLK-BB"]

    def test_two_listings_with_one_sku_are_named(self, tmp_path, capsys):
        matched, unmatched, rows = self._export(
            tmp_path, ["Handle", "Title", "Tags", "Variant SKU"],
            ["a", "Black Bolt Booster Box", "", ""], ["b", "Black Bolt Booster Box - Pre-Order", "", ""])
        update_shopify_skus.print_summary(matched, unmatched, update_shopify_skus.repeated_skus(rows))
        assert "BLK-BB: Black Bolt Booster Box; Black Bolt Booster Box - Pre-Order" in capsys.readouterr().out

    def test_two_equal_fits_are_reported_not_guessed(self, tmp_path, capsys):
        export, skus_csv = tmp_path / "export.csv", tmp_path / "skus.csv"
        with open(export, "w", newline="") as f:
            csv.writer(f).writerows([["Handle", "Title", "Tags", "Variant SKU"],
                                     ["etb", "Black Bolt Elite Trainer Box", "", "OLD-1"]])
        with open(skus_csv, "w", newline="") as f:
            csv.writer(f).writerows([
                ["Product ID", "SKU", "Generation", "Set Code", "Set Name", "Product Type", "Variant",
                 "Shopify Handle (suggested)"],
                ["1", "RM", SV, "BLK", "Black Bolt", ETB, "Roaring Moon", ""],
                ["2", "IV", SV, "BLK", "Black Bolt", ETB, "Iron Valiant", ""],
            ])
        matched, unmatched, rows = update_shopify_skus.process_shopify_export(str(export), str(skus_csv))
        assert matched == [] and rows[1][3] == "OLD-1"
        update_shopify_skus.print_summary(matched, unmatched)
        assert "more than one SKU: RM, IV" in capsys.readouterr().out

    def test_variant_rows_keep_their_own_sku(self, tmp_path):
        export, skus_csv = tmp_path / "export.csv", tmp_path / "skus.csv"
        with open(export, "w", newline="") as f:
            csv.writer(f).writerows([
                ["Handle", "Title", "Tags", "Variant SKU"],
                ["bb", "Black Bolt Booster Box", "", "OLD-1"],
                ["bb", "", "", "OLD-2"],
            ])
        with open(skus_csv, "w", newline="") as f:
            csv.writer(f).writerows([
                ["Product ID", "SKU", "Generation", "Set Code", "Set Name", "Product Type", "Variant",
                 "Shopify Handle (suggested)"],
                ["1", "BLK-BB", "SV", "BLK", "Black Bolt", "Booster Box", "", ""],
            ])
        _, _, rows = update_shopify_skus.process_shopify_export(str(export), str(skus_csv))
        assert [row[3] for row in rows[1:]] == ["BLK-BB", "OLD-2"]


# --------------------------------------------------------------------------- #
# compare_prices.py
# --------------------------------------------------------------------------- #
def variant(sku, price, title="Box", handle="box", option="Default Title", cost=None):
    return {"sku": sku, "price": price, "selectedOptions": [{"value": option}],
            "product": {"title": title, "handle": handle},
            "inventoryItem": {"unitCost": cost and {"amount": cost}}}


def page(variants, cursor=None):
    return {"data": {"productVariants": {
        "nodes": variants, "pageInfo": {"hasNextPage": cursor is not None, "endCursor": cursor or "last"}}}}


def graphql_error(code, message="no"):
    return {"errors": [{"message": message, "extensions": {"code": code}}]}


def shopify(*answers):
    """Shopify's GraphQL API: one answer per request, a body, an HTTP status or an exception."""
    responses = []
    for answer in answers:
        if isinstance(answer, Exception):
            responses.append(answer)
            continue
        response = MagicMock(status_code=answer if isinstance(answer, int) else 200,
                             headers={"Location": "https://elsewhere.example/"})
        response.json.return_value = answer
        responses.append(response)
    return patch.object(compare_prices.requests, "post", side_effect=responses)


def fetch_api(version="2026-10"):
    with patch.object(compare_prices.time, "sleep"):
        return compare_prices.fetch_shopify_products_api("store.myshopify.com", "shpat_x", version)


class TestShopifyApi:
    THROTTLED = graphql_error("THROTTLED", "Throttled")

    def test_costs_come_with_the_prices_in_one_request_per_page(self):
        with shopify(page([variant("A", "20.00", cost="12.50")], cursor="c1"), page([variant("B", "30.00")])) as post:
            products = fetch_api("2024-07")
        assert {sku: (p["shopify_price"], p["shopify_cost"]) for sku, p in products.items()} == {
            "A": (20.0, 12.5), "B": (30.0, None)}
        assert [call.kwargs["json"]["variables"] for call in post.call_args_list] == [{"cursor": None}, {"cursor": "c1"}]
        for call in post.call_args_list:
            assert call.args == ("https://store.myshopify.com/admin/api/2024-07/graphql.json",)
            assert call.kwargs["timeout"] and call.kwargs["allow_redirects"] is False
            assert call.kwargs["headers"]["X-Shopify-Access-Token"] == "shpat_x"

    def test_variants_without_a_sku_or_a_price_are_left_out(self):
        with shopify(page([variant(None, "20"), variant(" ", "20"), variant("C", None), variant("D", "5")])):
            assert list(fetch_api()) == ["D"]

    def test_a_throttled_or_failed_request_is_tried_again(self, caplog):
        with shopify(self.THROTTLED, 502, compare_prices.requests.Timeout("slow"), 429, page([variant("A", "20")])):
            assert list(fetch_api()) == ["A"]
        assert "throttled" in caplog.text

    @pytest.mark.parametrize("answers, said", [
        ([THROTTLED] * 5, "Shopify did not answer (throttled)"),
        ([401], "unauthorized"), ([403], "read_products"), ([404], "2026-10"), ([301], "elsewhere.example"),
        ([402], "HTTP 402"),
        ([graphql_error("ACCESS_DENIED")] * 2, "read_products"),
        ([{"errors": [{"message": "Field 'x' doesn't exist"}]}], "Field 'x' doesn't exist"),
        ([{"errors": "[API] Invalid API key"}], "[API] Invalid API key"),
        ([{}], "no products"), ([[]], "could not be read"),
    ])
    def test_anything_else_ends_with_the_reason(self, answers, said):
        with shopify(*answers) as post, pytest.raises(SystemExit) as info:
            fetch_api()
        assert said in info.value.code  # a text exits with status 1
        assert post.call_count == len(answers)

    def test_costs_that_are_refused_are_said_once_and_the_prices_still_come(self, caplog):
        with shopify(graphql_error("ACCESS_DENIED"), page([variant("A", "20")], cursor="c1"),
                     page([variant("B", "30")])) as post:
            assert list(fetch_api()) == ["A", "B"]
        asked = ["unitCost" in call.kwargs["json"]["query"] for call in post.call_args_list]
        assert asked == [True, False, False]
        assert caplog.text.count("costs, profits and margins are N/A") == 1

    def test_one_known_cost_is_enough_to_say_nothing(self, caplog):
        with shopify(page([variant("A", "20", cost="1"), variant("B", "30")])):
            fetch_api()
        assert "N/A" not in caplog.text

    def test_the_default_version_is_a_supported_one(self):
        with patch.dict(os.environ, {"SHOPIFY_STORE_DOMAIN": "s", "SHOPIFY_ADMIN_API_TOKEN": "t"}):
            os.environ.pop("SHOPIFY_API_VERSION", None)
            sys.modules["secretsFile"].SHOPIFY_API_VERSION = None
            assert secrets_loader.load_shopify_credentials()[2] == "2026-10"
            os.environ["SHOPIFY_API_VERSION"] = "2024-07"  # an older one in the settings stays
            assert secrets_loader.load_shopify_credentials()[2] == "2024-07"


class TestShopifyColumns:
    """Shopify files with the older and the newer column names, as the website reads them."""

    OLD = ["Handle", "Title", "Tags", "Option1 Value", "Variant SKU", "Variant Price", "Cost per item"]
    NEW = ["URL handle", "title", "Tags", "Option1 value", "SKU", " Price", "Cost per item"]
    ROWS = [["bb", "Black Bolt Booster Box", "", "Default Title", "BLK-BB", "200", "150"],
            ["bb", "", "", "", "", "", ""]]

    def _write(self, path, *rows):
        with open(path, "w", newline="") as f:
            csv.writer(f).writerows(rows)
        return str(path)

    def _mapping(self, path):
        return self._write(path, ["Product ID", "SKU", "Generation", "Set Code", "Set Name", "Product Type", "Variant",
                                  "Shopify Handle (suggested)"],
                           ["1", "SV-BLK-BB", "Scarlet & Violet", "BLK", "Black Bolt", "Booster Box", "", ""])

    def test_the_names_are_the_websites(self):
        source = open(os.path.join(REPO_ROOT, "frontend", "app", "compare", "shopifyCsv.ts")).read()
        block = re.search(r"const COLUMNS = \{(.*?)\} as const", source, re.DOTALL)[1]
        website = {column: tuple(re.findall(r'"([^"]+)"', names))
                   for column, names in re.findall(r"(\w+): \[([^\]]*)\]", block)}
        ours = {column: tuple(name.lower() for name in names)
                for column, names in update_shopify_skus.SHOPIFY_COLUMNS.items() if column != "tags"}
        assert ours == website

    def test_both_spellings_give_the_same_products(self, tmp_path):
        old, new = (compare_prices.load_shopify_products(self._write(tmp_path / "x.csv", header, *self.ROWS))
                    for header in (self.OLD, self.NEW))
        assert old == new == {"BLK-BB": {"sku": "BLK-BB", "title": "Black Bolt Booster Box", "shopify_price": 200.0,
                                         "shopify_cost": 150.0, "handle": "bb", "tags": ""}}

    @pytest.mark.parametrize("header", [OLD, NEW, [name for name in NEW if name != "Tags"]])
    def test_the_updated_file_keeps_its_own_header(self, tmp_path, header):
        rows = [[value for name, value in zip(self.NEW, row) if name in header or header is self.OLD]
                for row in self.ROWS]
        export, out = self._write(tmp_path / "export.csv", header, *rows), tmp_path / "out.csv"
        with patch.object(sys, "argv", ["x", "--shopify", export, "--mapping", self._mapping(tmp_path / "m.csv"),
                                        "--apply", "--output", str(out)]):
            update_shopify_skus.main()
        written = list(csv.reader(open(out)))
        assert written[0] == header
        assert [cell for row in written[1:] for cell in row] == [
            "SV-BLK-BB" if cell == "BLK-BB" else cell for row in rows for cell in row]

    @pytest.mark.parametrize("script, header, named", [
        (compare_prices, ["Handle", "Title"], ["Variant SKU or SKU", "Variant Price or Price"]),
        (compare_prices, ["Handle", "Title", "SKU"], ["Variant Price or Price"]),
        (update_shopify_skus, ["Handle", "Title", "Price"], ["Variant SKU or SKU"]),
        (update_shopify_skus, [], ["Variant SKU or SKU", "Title"]),
    ])
    def test_a_file_without_the_columns_ends_with_a_message(self, tmp_path, script, header, named):
        """compare_prices.py printed a whole report with zeros, and ended as a success."""
        export = self._write(tmp_path / "x.csv", *([header, ["a"] * len(header)] if header else []))
        with patch.object(sys, "argv", ["x", "--shopify", export]
                          + (["--mapping", self._mapping(tmp_path / "m.csv")] if script is update_shopify_skus else [])), \
             patch.object(compare_prices, "fetch_exchange_rate", return_value=(1.4, "2026-12-24")), \
             pytest.raises(SystemExit) as info:
            script.main()
        assert all(name in info.value.code for name in named)  # a text exits with status 1


class TestComparePrices:
    def test_a_repeated_sku_in_the_export_is_reported(self, tmp_path, caplog):
        export = tmp_path / "export.csv"
        with open(export, "w", newline="") as f:
            csv.writer(f).writerows([["Handle", "Title", "Variant SKU", "Variant Price"],
                                     ["a", "Box", "BB", "70"], ["b", "Box Case", "BB", "900"], ["c", "Pack", "BP", "6"]])
        assert len(compare_prices.load_shopify_products(str(export))) == 2
        assert "BB (Box, Box Case)" in caplog.text and "BP" not in caplog.text

    def test_every_variant_of_an_export_is_compared(self, tmp_path):
        """Only the first variant's row has a title in a Shopify CSV; the API gives the same three."""
        export = tmp_path / "export.csv"
        with open(export, "w", newline="") as f:
            csv.writer(f).writerows([
                ["Handle", "Title", "Option1 Value", "Variant SKU", "Variant Price"],
                ["bb", "Surging Sparks Booster Box", "Case of 6", "CASE-1", "2500"], ["bb", "", "Single box", "BB", "200"],
                ["bb", "", "", "", ""], ["etb", "Surging Sparks ETB", "Default Title", "ETB", "80"]])
        from_csv = compare_prices.load_shopify_products(str(export))
        with shopify(page([
                variant("CASE-1", "2500", "Surging Sparks Booster Box", "bb", "Case of 6"),
                variant("BB", "200", "Surging Sparks Booster Box", "bb", "Single box"),
                variant("ETB", "80", "Surging Sparks ETB", "etb")])):
            from_api = fetch_api()
        assert from_csv == from_api
        assert {sku: (item["title"], item["shopify_price"]) for sku, item in from_csv.items()} == {
            "CASE-1": ("Surging Sparks Booster Box - Case of 6", 2500.0),
            "BB": ("Surging Sparks Booster Box - Single box", 200.0), "ETB": ("Surging Sparks ETB", 80.0)}

    def test_the_report_shows_which_variant_it_is_about(self, capsys):
        title = "Pokemon Scarlet & Violet Surging Sparks Booster Box - Single box"
        shop = {"BB": {"sku": "BB", "title": title, "shopify_price": 20.0, "shopify_cost": None}}
        for show_usd in (False, True):
            compare_prices.print_report(
                compare_prices.compare_prices(shop, {"BB": {"sku": "BB", "market_price": 90.0}}, 1.4, 5.0), 5.0, show_usd)
            assert title in capsys.readouterr().out

    # Product 340 was the Premium Collection of its set, SKU SV-SSP-PC, until it
    # got the variant "Ogerpon ex". Then a new product got that SKU.
    MARKET_ROWS = [
        {"sku": sku, "usd_price": price, "set_name": "Surging Sparks", "set_code": "SSP", "variant": variant,
         "generation_name": "Scarlet & Violet", "product_type_name": "x", "product_type_label": label}
        for sku, price, label, variant in [
            ("SV-SSP-PC", 210.5, "Premium Collection", None), ("SV-SSP-PC-OGEEX", 58.0, "Premium Collection", "Ogerpon ex"),
            ("SV-SSP-BB", 150.0, "Booster Box", None), ("SV-SSP-ETB", 60.0, "Elite Trainer Box", None),
            ("SV-SSP-EXB-ALC", 20.0, "ex Box", "Alcremie")]]

    def _compare(self, shop):
        with patch.object(compare_prices, "supabase") as sb:
            sb.rpc.return_value.execute.return_value.data = self.MARKET_ROWS
            market = compare_prices.fetch_pokefin_prices()
        return compare_prices.compare_prices(shop, market, 1.4, 5.0, "2026-12-23",
                                             compare_prices.sku_doubts(shop, market))

    def test_a_listing_with_another_products_sku_is_named(self, tmp_path, capsys):
        export = tmp_path / "export.csv"
        with open(export, "w", newline="") as f:
            csv.writer(f).writerows([
                ["Handle", "Title", "Tags", "Variant SKU", "Variant Price"],
                ["ogerpon", "Surging Sparks Ogerpon ex Premium Collection", "", "SV-SSP-PC", "85"],
                ["bb", "Surging Sparks Booster Box", "", "SV-SSP-BB", "150"],
                ["etb", "Surging Sparks Booster Box Case of 6", "", "SV-SSP-ETB", "900"],
                ["mine", "A sticker", "", "MY-OWN", "2"]])
        results = self._compare(compare_prices.load_shopify_products(str(export)))
        compare_prices.print_report(results, 5.0)
        out = capsys.readouterr().out
        warning, report = out.split("SKUS THAT MAY BELONG TO ANOTHER PRODUCT:")[1].split("BELOW MARKET VALUE")
        assert "Surging Sparks Ogerpon ex Premium Collection has SV-SSP-PC\n" in warning
        assert "This SKU is Surging Sparks Premium Collection. The title fits SV-SSP-PC-OGEEX." in warning
        assert "This SKU is Surging Sparks Elite Trainer Box." in warning
        assert "has SV-SSP-BB" not in warning and "MY-OWN" not in warning
        assert "Surging Sparks Ogerpon ex Premium Collection  <- check the SKU" in report
        assert "BELOW (check the SKU)" in report

        out = tmp_path / "comparison.csv"
        compare_prices.export_alerts(results, str(out), 5.0)
        checks = {row["SKU"]: row["SKU Check"] for row in csv.DictReader(open(out))}
        assert checks["SV-SSP-PC"].endswith("The title fits SV-SSP-PC-OGEEX.")
        assert (checks["SV-SSP-BB"], checks["MY-OWN"]) == ("", "")

    def test_nothing_is_said_when_every_sku_fits(self, tmp_path, capsys):
        """The variant can be in the tags alone. The API sends them as a list, the file as one cell."""
        listing = variant("SV-SSP-EXB-ALC", "30", "Surging Sparks ex Box", "ex")
        listing["product"]["tags"] = ["Pokemon", "Alcremie"]
        with shopify(page([listing, variant("SV-SSP-BB", "150", "Surging Sparks Booster Box", "bb")])):
            from_api = fetch_api()
        export = tmp_path / "export.csv"
        with open(export, "w", newline="") as f:
            csv.writer(f).writerows([
                ["Handle", "Title", "Tags", "Variant SKU", "Variant Price"],
                ["ex", "Surging Sparks ex Box", "Pokemon, Alcremie", "SV-SSP-EXB-ALC", "30"],
                ["bb", "Surging Sparks Booster Box", "", "SV-SSP-BB", "150"]])
        from_csv = compare_prices.load_shopify_products(str(export))
        assert from_csv == from_api
        compare_prices.print_report(self._compare(from_csv), 5.0)
        out = capsys.readouterr().out
        assert "check the SKU" not in out and "ANOTHER PRODUCT" not in out

    def test_uses_the_price_the_site_shows(self):
        with patch.object(compare_prices, "supabase") as sb:
            sb.rpc.return_value.execute.return_value.data = [
                {"id": 1, "sku": "A", "usd_price": 10.0, "price_recorded_at": "2026-12-24T08:00:00",
                 "set_name": "Base", "product_type_label": "Booster Box"},
                {"id": 2, "sku": "B", "usd_price": None, "price_recorded_at": "2026-05-08T08:00:00"},
                {"id": 3, "sku": None, "usd_price": 5.0},
            ]
            prices = compare_prices.fetch_pokefin_prices()
        sb.rpc.assert_called_once_with("get_market_product_summaries", {})
        assert set(prices) == {"A", "B"}
        assert (prices["B"]["market_price"], prices["B"]["price_date"]) == (None, "2026-05-08")

    def test_export_rows_line_up_with_the_header(self, tmp_path):
        shop = {"A": {"sku": "A", "title": "a", "shopify_price": 20.0, "shopify_cost": 5.0},
                "O": {"sku": "O", "title": "o", "shopify_price": 20.0, "shopify_cost": 5.0},
                "Z": {"sku": "Z", "title": "z", "shopify_price": 20.0, "shopify_cost": None}}
        market = {"A": {"sku": "A", "market_price": 10.0, "price_date": "2026-12-24"},
                  "O": {"sku": "O", "market_price": None, "price_date": "2026-05-08", "set_name": "Base",
                        "product_type": "Booster Box"}}
        results = compare_prices.compare_prices(shop, market, 1.4, 5.0, "2026-12-23")
        out = tmp_path / "alerts.csv"
        compare_prices.export_alerts(results, str(out), 5.0)
        header, matched, unpriced, unmatched = list(csv.reader(open(out)))
        assert len(header) == len(matched) == len(unpriced) == len(unmatched)
        matched, unpriced, unmatched = (dict(zip(header, row)) for row in (matched, unpriced, unmatched))
        assert (matched["Price Date"], matched["Exchange Rate"], matched["Exchange Rate Date"]) == (
            "2026-12-24", "1.4000", "2026-12-23")
        assert unpriced == {
            **dict.fromkeys(header, ""), "SKU": "O", "Title": "o", "Shopify Price": "20.00", "Shopify Cost": "5.00",
            "Shopify Profit": "15.00", "Status": "NO MARKET PRICE", "Set": "Base", "Product Type": "Booster Box",
            "Price Date": "2026-05-08"}
        assert unmatched["Status"] == "NO MATCH"

    def test_the_report_prints(self, capsys):
        shop = {s: {"sku": s, "title": s, "shopify_price": 20.0, "shopify_cost": 5.0} for s in "ABC"}
        market = {"A": {"sku": "A", "market_price": 10.0}, "B": {"sku": "B", "market_price": 90.0},
                  "C": {"sku": "C", "market_price": None, "price_date": "2026-05-08"}}
        results = compare_prices.compare_prices(shop, market, 1.4, 5.0, "2026-12-23")
        compare_prices.print_report(results, 5.0, show_usd=True)
        out = capsys.readouterr().out
        assert "last priced 2026-05-08" in out
        assert "1 USD = 1.4000 CAD (Bank of Canada rate of 2026-12-23)" in out

    def _rate(self, *reads):
        """fetch_exchange_rate with one answer (rows, or an exception) for each read."""
        with patch.object(compare_prices, "supabase") as sb, patch.object(compare_prices.time, "sleep"):
            sb.table.return_value.select.return_value.order.return_value.limit.return_value.execute.side_effect = [
                r if isinstance(r, Exception) else MagicMock(data=r) for r in reads]
            return compare_prices.fetch_exchange_rate()

    ROWS = [{"usd_to_cad": 1.401, "recorded_at": "2026-12-23T00:00:00"}]

    def test_the_rate_is_read_again_after_a_failure(self):
        assert self._rate(TimeoutError(), TimeoutError(), self.ROWS) == (1.401, "2026-12-23")

    @pytest.mark.parametrize("reads", [[TimeoutError()] * 3, [[]]])
    def test_without_a_rate_nothing_is_compared(self, reads):
        """A made-up rate marks listings below market as OK."""
        with pytest.raises(SystemExit) as info:
            self._rate(*reads)
        assert "no prices were compared" in info.value.code  # a text exits with status 1

    def test_token_comes_from_the_environment(self):
        with patch.dict(os.environ, {"SHOPIFY_ADMIN_API_TOKEN": "shpat_env",
                                     "SHOPIFY_STORE_DOMAIN": "store.myshopify.com"}):
            domain, token, _ = compare_prices._get_shopify_credentials(None, None)
        assert (domain, token) == ("store.myshopify.com", "shpat_env")

    def test_shopify_token_flag_is_refused_without_echoing_it(self, capsys):
        with patch.object(sys, "argv", ["compare_prices.py", "--shopify-source", "api",
                                        "--shopify-token", "shpat_do_not_print"]), \
             patch.object(compare_prices, "fetch_exchange_rate") as rate, \
             pytest.raises(SystemExit) as info:
            compare_prices.main()
        assert info.value.code == 2
        rate.assert_not_called()
        err = capsys.readouterr().err
        assert "SHOPIFY_ADMIN_API_TOKEN" in err
        assert "shpat_do_not_print" not in err
