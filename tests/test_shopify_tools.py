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
import update_shopify_skus  # noqa: E402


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
        answer = MagicMock(status_code=200, links={})
        answer.json.return_value = {"products": [
            {"title": "Surging Sparks Booster Box", "handle": "bb", "variants": [
                {"title": "Case of 6", "option1": "Case of 6", "sku": "CASE-1", "price": "2500"},
                {"title": "Single box", "option1": "Single box", "sku": "BB", "price": "200"}]},
            {"title": "Surging Sparks ETB", "handle": "etb", "variants": [
                {"title": "Default Title", "option1": "Default Title", "sku": "ETB", "price": "80"}]}]}
        with patch.object(compare_prices.requests, "get", return_value=answer):
            from_api = compare_prices.fetch_shopify_products_api("store.myshopify.com", "token", "2024-07")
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
