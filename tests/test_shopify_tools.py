#!/usr/bin/env python3
"""
Tests for the Shopify helpers: generate_skus.py, update_shopify_skus.py and
compare_prices.py.

Run with: python -m pytest tests/test_shopify_tools.py -v
"""
import csv
import os
import random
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
                "Z": {"sku": "Z", "title": "z", "shopify_price": 20.0, "shopify_cost": None}}
        market = {"A": {"sku": "A", "market_price": 10.0, "price_date": "2026-12-24"}}
        results = compare_prices.compare_prices(shop, market, 1.4, 5.0)
        out = tmp_path / "alerts.csv"
        compare_prices.export_alerts(results, str(out), 5.0)
        header, matched, unmatched = list(csv.reader(open(out)))
        assert len(header) == len(matched) == len(unmatched)
        assert dict(zip(header, matched))["Price Date"] == "2026-12-24"
        assert dict(zip(header, unmatched))["Status"] == "NO MATCH"

    def test_the_report_prints(self, capsys):
        shop = {s: {"sku": s, "title": s, "shopify_price": 20.0, "shopify_cost": 5.0} for s in "ABC"}
        market = {"A": {"sku": "A", "market_price": 10.0}, "B": {"sku": "B", "market_price": 90.0},
                  "C": {"sku": "C", "market_price": None, "price_date": "2026-05-08"}}
        results = compare_prices.compare_prices(shop, market, 1.4, 5.0)
        compare_prices.print_report(results, 5.0, show_usd=True)
        assert "last priced 2026-05-08" in capsys.readouterr().out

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
