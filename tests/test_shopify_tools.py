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

    def test_twins_are_named(self):
        rows = [product(344), product(369), product(370, variant="Tin"), product(371, active=False)]
        assert [[p["id"] for p in group] for group in generate_skus.find_twins(rows)] == [[344, 369]]


# --------------------------------------------------------------------------- #
# update_shopify_skus.py
# --------------------------------------------------------------------------- #
def mapping(sku, variant="", product_type="Booster Box"):
    return {"product_id": "1", "sku": sku, "generation": "SV", "set_code": "BLK", "set_name": "Black Bolt",
            "product_type": product_type, "variant": variant, "shopify_handle": ""}


def match(title, *entries):
    found = update_shopify_skus.find_best_match({"title": title, "tags": "", "handle": ""}, list(entries))
    return found and found["sku"]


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
