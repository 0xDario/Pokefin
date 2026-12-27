#!/usr/bin/env python3
"""
Tests for the scraper hardening (review 2026-09-25, WP16) and the pipeline
bugs found in December 2026: old, foreign-language and implausible prices,
pictures of other products, runs that failed silently, Chrome as a hard
dependency, overlapping work, and secrets in Chrome's environment.

Run with: python -m pytest tests/test_pipeline_hardening.py -v
"""
import glob
import os
import signal
import sys
from datetime import date, datetime, timedelta, timezone
from unittest.mock import MagicMock, patch

import httpx
import pytest
from postgrest.exceptions import APIError

# Mock external dependencies before importing main
sys.modules['secretsFile'] = MagicMock()
sys.modules['secretsFile'].SUPABASE_URL = 'https://test.supabase.co'
sys.modules['secretsFile'].SUPABASE_KEY = 'test-key'

import database  # noqa: E402
import main  # noqa: E402
import revalidate_hook  # noqa: E402
from selenium.common.exceptions import TimeoutException  # noqa: E402

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
NOW = datetime(2026, 12, 24, 12, 0, tzinfo=timezone.utc)
TODAY = NOW.date()
PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 2000
OTHER_PNG = b"\x89PNG\r\n\x1a\n" + b"\x01" * 2000
STORED = "https://test.supabase.co/storage/v1/object/public/product-images/products/1.png"


@pytest.fixture(autouse=True)
def _no_sleep(monkeypatch):
    monkeypatch.setattr(main.time, "sleep", lambda seconds: None)
    monkeypatch.setattr(main, "_volume_tables_missing", False)


def bucket(day, price="10.00", qty="0"):
    return {"bucketStartDate": str(day), "marketPrice": price,
            "quantitySold": qty, "transactionCount": qty}


def answer(*buckets, language="English"):
    return [{"variant": "Normal", "language": language, "buckets": list(buckets)}]


class Tcg:
    """A scripted TCGplayer price API: {range: list of results, or an HTTP status}."""

    def __init__(self, ranges):
        self.ranges = ranges
        self.asked = []

    def get(self, url, **kwargs):
        key = url.split("range=")[1]
        self.asked.append(key)
        value = self.ranges.get(key, [])
        response = MagicMock(status_code=value if isinstance(value, int) else 200)
        response.json.return_value = {"count": 0, "result": value or None}
        return response

    def close(self):
        pass


def market(ranges, url="https://www.tcgplayer.com/product/123"):
    tcg = Tcg(ranges)
    with patch.object(main, "datetime", wraps=datetime) as clock:
        clock.now.return_value = NOW
        result = main.fetch_product_market_data(url, tcg, db_product_id=7)
    return result, tcg


# --------------------------------------------------------------------------- #
# Which price counts as today's
# --------------------------------------------------------------------------- #
class TestPriceFreshness:
    def test_a_months_old_price_is_not_todays_price(self):
        """The month is empty and the only priced bucket is nine months old."""
        result, tcg = market({"annual": answer(bucket("2026-03-23", "449.95"))})
        assert tcg.asked == ["month", "quarter", "semi-annual", "annual"]
        assert result["status"] == "stale"
        assert result["price"] is None
        assert result["price_date"] == date(2026, 3, 29)  # last day of that week

    def test_the_tolerance_counts_from_the_last_day_of_the_bucket(self):
        # A weekly bucket that started 20 days ago ended 14 days ago.
        start = TODAY - timedelta(days=20)
        result, _ = market({"annual": answer(bucket(start, "50"))})
        assert (result["status"], result["price"]) == ("ok", 50.0)
        result, _ = market({"annual": answer(bucket(start - timedelta(days=1), "50"))})
        assert (result["status"], result["price"]) == ("stale", None)

    def test_an_old_daily_bucket_is_stale_too(self):
        result, tcg = market({"month": answer(
            bucket(TODAY - timedelta(days=20), "50", "1"), bucket(TODAY, "0", "0"))})
        assert result["status"] == "stale"
        assert tcg.asked == ["month"]

    @pytest.mark.parametrize("refusal", [403, 404, 429, 500])
    def test_a_refused_day_is_never_replaced_by_a_week(self, refusal):
        """A healthy product used to get the weekly bucket's price as today's."""
        result, tcg = market({"month": refusal, "quarter": answer(bucket(TODAY, "70")),
                              "annual": answer(bucket(TODAY, "70"))})
        assert result["status"] == "refused"
        assert result["price"] is None
        assert set(tcg.asked) == {"month"}
        assert result["sales_buckets"] == [] and not result["no_sales_last_month"]

    def test_a_passing_failure_is_retried_once(self):
        tcg = Tcg({"month": answer(bucket(TODAY, "70"))})
        real_get = tcg.get
        failures = [TimeoutError("slow")]

        def flaky(url, **kwargs):
            if failures:
                raise failures.pop()
            return real_get(url, **kwargs)

        tcg.get = flaky
        assert main.fetch_latest_market_data_from_api(tcg, "1", today=TODAY)["price"] == 70.0

    @pytest.mark.parametrize("body", [["not a dict"], {"errors": ["maintenance"]}])
    def test_an_unexpected_answer_counts_as_a_refusal(self, body):
        session = MagicMock()
        session.get.return_value.status_code = 200
        session.get.return_value.json.return_value = body
        assert main.fetch_latest_market_data_from_api(session, "1")["status"] == "refused"

    @pytest.mark.parametrize("price", ["NaN", "Infinity", "-3", "0", "n/a", None])
    def test_unusable_numbers_are_no_price(self, price):
        result, _ = market({"month": answer(bucket(TODAY, price))})
        assert result["price"] is None


class TestLanguage:
    URL = "https://www.tcgplayer.com/product/123?Language=Japanese"

    def test_another_language_is_never_used(self):
        """Month has English only; the Japanese price is 50 days old."""
        result, _ = market({
            "month": answer(bucket(TODAY, "289.99", "4")),
            "quarter": answer(bucket(TODAY, "289.99", "4"))
            + answer(bucket(TODAY - timedelta(days=52), "61.50", "1"), language="Japanese"),
        }, url=self.URL)
        assert result["status"] == "stale"
        assert result["price"] is None
        assert result["sales_buckets"] == []

    def test_the_right_language_is_picked_whatever_its_position_or_case(self):
        result, _ = market({"month": answer(bucket(TODAY, "289.99"))
                            + answer(bucket(TODAY, "61.50"), language="japanese")}, url=self.URL)
        assert result["price"] == 61.5

    def test_all_means_no_filter(self):
        result, _ = market({"month": answer(bucket(TODAY, "289.99"))},
                           url="https://www.tcgplayer.com/product/123?Language=all")
        assert result["price"] == 289.99

    def test_all_three_scripts_share_one_picker(self):
        import backfill_historical_prices
        import backfill_sales_volume
        assert main.select_api_result is backfill_historical_prices.select_api_result
        assert main.select_api_result is backfill_sales_volume.select_api_result

    def test_our_own_variant_labels_do_not_filter(self):
        data = {"result": answer(bucket(TODAY))}
        assert main.select_api_result(data, preferred_variant="Pokemon Center") is not None

    def test_backfills_store_nothing_of_another_language(self):
        import backfill_historical_prices as prices
        import backfill_sales_volume as sales
        data = {"result": answer(bucket(TODAY, "289.99", "4"))}
        with patch.object(prices, "_request_price_history", return_value=(data, None)):
            assert prices.extract_historical_prices_api(
                "1", preferred_language="Japanese", session=MagicMock()) == ([], True)
        with patch.object(sales, "fetch_price_history_json", return_value=data):
            assert sales.extract_sales_history_api(
                "1", 7, preferred_language="Japanese", session=MagicMock()) == ([], True)


class TestZeroSales:
    def test_an_empty_month_of_a_known_product_means_nothing_sold(self):
        result, _ = market({"quarter": answer(bucket(TODAY - timedelta(days=60), "50", "1"))})
        assert result["no_sales_last_month"] is True

    def test_a_product_tcgplayer_does_not_report_on_stays_unknown(self):
        result, tcg = market({})
        assert result["status"] == "none"
        assert len(tcg.asked) == 4
        assert result["no_sales_last_month"] is False

    def test_a_contradicted_empty_month_is_not_zero(self):
        result, _ = market({"quarter": answer(bucket(TODAY - timedelta(days=3), "50", "2"))})
        assert result["no_sales_last_month"] is False

    @pytest.mark.parametrize("key, bucket_days", [("quarter", 3), ("annual", 7)])
    @pytest.mark.parametrize("quantity, days_inside, zero", [
        ("2", 1, False),   # only the bucket's last day is in the window
        ("2", 0, True),    # it ends the day before
        ("0", 1, True),
        (None, 1, False),  # the count is missing: unknown, not zero
    ])
    def test_a_sale_in_a_bucket_that_reaches_into_the_month(self, key, bucket_days, quantity, days_inside, zero):
        start = TODAY - timedelta(days=main.SALES_WINDOW_DAYS - 1 + bucket_days - days_inside)
        result, _ = market({key: answer(bucket(start, "50", quantity))})
        assert result["no_sales_last_month"] is zero

    @pytest.mark.parametrize("ranges", [
        {"month": [{"language": "English"}], "quarter": answer(bucket(TODAY - timedelta(days=60), "50", "1"))},
        {"quarter": answer({"startDate": "2026-12-20", "market": "50", "sold": "1"})},
    ])
    def test_an_answer_that_cannot_be_read_is_not_zero(self, ranges):
        """29 invented zero days would say that the product stopped selling."""
        assert market(ranges)[0]["no_sales_last_month"] is False

    def test_a_day_without_a_count_does_not_replace_a_stored_one(self):
        result, _ = market({"month": answer(bucket(TODAY, "50", None), bucket(TODAY - timedelta(days=1), "50", "2"))})
        assert result["price"] == 50.0
        assert [r["quantity_sold"] for r in result["sales_buckets"]] == [2]

    def test_a_coarser_range_does_not_undo_a_sale(self):
        result, _ = market({"quarter": answer(bucket(TODAY - timedelta(days=3), None, "2")),
                            "annual": answer(bucket(TODAY - timedelta(days=60), "50", "0"))})
        assert result["no_sales_last_month"] is False

    def test_zero_rows_cover_the_complete_days_only(self):
        rows = main.zero_sales_rows(7, TODAY)
        assert rows[0]["bucket_date"] == "2026-11-25"
        assert rows[-1]["bucket_date"] == "2026-12-23"
        assert len(rows) == 29 and {r["quantity_sold"] for r in rows} == {0}

    def test_stored_sales_are_never_overwritten(self):
        with patch.object(main, "supabase") as sb:
            main._store_zero_sales_days(7, TODAY)
        assert sb.table.return_value.upsert.call_args.kwargs["ignore_duplicates"] is True

    def test_month_buckets_without_a_price_still_count_sales(self):
        result, _ = market({"month": answer(bucket(TODAY, "0", "0"), bucket(TODAY - timedelta(days=1), "0", "0"))})
        assert [r["quantity_sold"] for r in result["sales_buckets"]] == [0, 0]


class TestListings:
    def test_an_unconfirmed_language_zero_is_not_stored(self):
        zero = {"active_listings": 0, "total_quantity_available": 0,
                "lowest_listing_price": None, "_languages_present": {}}
        with patch.object(main, "_fetch_listings_snapshot_once", side_effect=[zero, None]):
            assert main.fetch_listings_snapshot(MagicMock(), "1", preferred_language="Japanese") is None


# --------------------------------------------------------------------------- #
# Hold and confirm large moves (F083)
# --------------------------------------------------------------------------- #
    @staticmethod
    def _shop(languages, filter_works=True):
        """A listings endpoint with {language: listings}. Returns (session, filters it was sent)."""
        asked = []

        def post(url, json, **_):
            wanted = json["filters"]["term"].get("language")
            asked.append(wanted)
            here = {k: v for k, v in languages.items() if wanted is None or (filter_works and k in wanted)}
            total = sum(here.values())
            return MagicMock(status_code=200, json=lambda: {"results": [{
                "totalResults": total, "results": [{"price": 9.5}] if total else [], "aggregations": {
                    "quantity": [{"value": 1, "count": total}] if total else [],
                    "language": [{"value": k, "count": v} for k, v in here.items()]}}]})

        return MagicMock(post=post), asked

    @pytest.mark.parametrize("pinned, languages, filter_works, listings, units", [
        ("English|Japanese", {"English": 40, "Japanese": 3}, True, 43, 43),
        ("English,Japanese", {"English": 40, "Japanese": 3, "German": 5}, True, 43, 43),
        ("English|Japanese", {"German": 5}, True, 0, 0),
        # The answer ignores the filter: count what the unfiltered one names.
        ("English|Japanese", {"English": 40, "Japanese": 3}, False, 43, 43),
        ("English|Japanese", {"English": 40, "Japanese": 3, "German": 5}, False, 43, None),
        ("English", {"English": 40, "Japanese": 3}, True, 40, 40),
    ])
    def test_an_address_with_two_languages_counts_both(self, pinned, languages, filter_works, listings, units):
        session, asked = self._shop(languages, filter_works)
        found = main.fetch_listings_snapshot(session, "1", preferred_language=pinned)
        assert (found["active_listings"], found["total_quantity_available"]) == (listings, units)
        assert asked[0] == main.pinned_languages(pinned) and "|" not in "".join(asked[0])

    @pytest.mark.parametrize("answered, refusal", [
        (dict(status_code=500), "HTTP 500"),
        (dict(status_code=403), "HTTP 403"),
        (dict(status_code=200, json={"errors": ["blocked"]}), "unexpected answer"),
        (dict(status_code=200, json={"results": [{"results": []}]}), "no listings count in the answer"),
        (dict(status_code=200, json={"results": []}), None),  # an answer: nothing known
        (dict(status_code=200, json={"results": [{"totalResults": 3}]}), None),
    ])
    def test_a_refusal_is_told_apart_from_no_data(self, answered, refusal):
        session, refusals = MagicMock(), []
        session.post.return_value = MagicMock(
            status_code=answered["status_code"], json=lambda: answered.get("json"))
        main.fetch_listings_snapshot(session, "1", refusals=refusals)
        assert refusals == ([refusal] if refusal else [])


class TestEvaluateScrapedPrice:
    @pytest.mark.parametrize("new", [120.0, 40.0, 299.0])
    def test_ordinary_move_is_accepted(self, new):
        assert main.evaluate_scraped_price(new, 100.0, None, NOW) == "accept"

    def test_no_stored_price_is_accepted(self):
        assert main.evaluate_scraped_price(5000.0, None, None, NOW) == "accept"

    @pytest.mark.parametrize("bad", [0.0, -1.0, float("nan"), float("inf"), 500_000.0, 1_499_999.0])
    def test_impossible_values_are_rejected(self, bad):
        assert main.evaluate_scraped_price(bad, 100.0, None, NOW) == "reject"
        assert main.evaluate_scraped_price(bad, None, None, NOW) == "reject"

    @pytest.mark.parametrize("new", [300.0, 1000.0, 33.0, 0.01])
    def test_large_move_without_pending_is_held(self, new):
        assert main.evaluate_scraped_price(new, 100.0, None, NOW) == "hold"

    @pytest.mark.parametrize("new, held, hours, expected", [
        (1050.0, 1000.0, 4, "confirm"),
        (2000.0, 1000.0, 4, "hold"),    # does not match the held one
        (1000.0, 1000.0, 49, "hold"),   # the held one is too old
    ])
    def test_large_move_with_pending(self, new, held, hours, expected):
        pending = {"usd_price": held, "observed_at": NOW - timedelta(hours=hours)}
        assert main.evaluate_scraped_price(new, 100.0, pending, NOW) == expected

    def test_caps_match_migration(self):
        assert main.PRICE_ABSOLUTE_MAX_USD < main.PRICE_DB_MAX_USD == 1_000_000
        files = glob.glob(os.path.join(REPO_ROOT, "migrations", "*_price_plausibility_guard.sql"))
        assert len(files) == 1, files
        sql = open(files[0]).read()
        assert "usd_price < 1000000" in sql
        assert "product_price_pending" in sql

    def test_tolerance_matches_the_site(self):
        path = os.path.join(REPO_ROOT, "frontend", "app", "lib", "marketPulse.ts")
        assert (f"PRICE_STALENESS_TOLERANCE_DAYS = {main.PRICE_STALENESS_TOLERANCE_DAYS}"
                in open(path, encoding="utf-8").read())


class TestPendingPriceStore:
    def test_rows_are_parsed_and_incomplete_ones_skipped(self):
        with patch.object(main, "supabase") as sb:
            sb.table.return_value.select.return_value.execute.return_value.data = [
                {"product_id": 7, "usd_price": 99.5, "observed_at": "2026-09-28T08:00:00+00:00"},
                {"product_id": 8, "usd_price": None, "observed_at": "2026-09-28T08:00:00+00:00"},
            ]
            pending = main.load_pending_prices()
        assert list(pending) == [7]
        assert pending[7]["observed_at"].tzinfo is not None

    def test_a_missing_table_reads_as_none(self):
        with patch.object(main, "supabase") as sb:
            sb.table.return_value.select.return_value.execute.side_effect = Exception("PGRST205")
            assert main.load_pending_prices() is None

    def _read(self, *outcomes):
        with patch.object(main, "supabase") as sb:
            read = sb.table.return_value.select.return_value.execute
            read.side_effect = outcomes
            return main.load_pending_prices(), read.call_count

    TIMEOUT = Exception("{'code': '57014', 'message': 'canceling statement due to statement timeout'}")

    def test_a_passing_failure_is_retried(self):
        row = {"product_id": 7, "usd_price": 99.5, "observed_at": "2026-09-28T08:00:00+00:00"}
        pending, reads = self._read(self.TIMEOUT, MagicMock(data=[row]))
        assert list(pending) == [7] and reads == 2

    def test_a_lasting_failure_does_not_turn_the_check_off(self):
        """None would write every large move unconfirmed; {} holds it for the next run."""
        pending, reads = self._read(*[self.TIMEOUT] * main.PENDING_READ_ATTEMPTS)
        assert pending == {} and reads == main.PENDING_READ_ATTEMPTS
        _, db, _ = run([product(1)], [priced(340.0)], pending=pending)
        assert not db.did("products", "update") and not db.did("product_price_history", "insert")
        assert db.did("product_price_pending", "upsert")[0]["usd_price"] == 340.0


# --------------------------------------------------------------------------- #
# update_prices as a whole
# --------------------------------------------------------------------------- #
class FakeDb:
    """
    Records every write in order; `fail` names (table, operation) pairs that
    raise. `away`, given every write tried so far, says whether this one times out.
    """

    def __init__(self, fail=(), rows=None, away=None):
        self.calls = []
        self.tried = []
        self.away = away
        self.rows = rows or {}  # {table: what a select returns}
        self.fail = set(fail)

    def table(self, name):
        table = MagicMock()

        def op(kind):
            def call(payload=None, **kwargs):
                query = MagicMock()

                def execute():
                    self.tried.append((name, kind))
                    if self.away and self.away(self.tried):
                        raise httpx.ReadTimeout("The read operation timed out")
                    if (name, kind) in self.fail:
                        raise RuntimeError(f"{name} {kind} failed")
                    self.calls.append((name, kind, payload))
                    return MagicMock(data=[])

                query.execute.side_effect = execute
                query.eq.return_value = query
                return query
            return call

        for kind in ("insert", "update", "upsert", "delete"):
            getattr(table, kind).side_effect = op(kind)
        for step in ("select", "eq", "gt", "gte", "limit"):
            getattr(table, step).return_value = table
        rows = list(self.rows.get(name, []))

        def order(column, desc=False, **_):
            rows.sort(key=lambda row: row[column], reverse=desc)
            return table

        table.order.side_effect = order
        table.execute.return_value = MagicMock(data=rows)
        return table

    def did(self, name, kind):
        return [p for n, k, p in self.calls if (n, k) == (name, kind)]


def product(pid, price=100.0, hours_ago=30, picture_checked=timedelta(0), image=STORED):
    now = datetime.now(timezone.utc)
    return {
        "id": pid, "url": f"https://www.tcgplayer.com/product/{240000 + pid}/x", "usd_price": price,
        "image_url": image,
        "last_updated": (now - timedelta(hours=hours_ago)).isoformat(),
        "last_image_update": None if picture_checked is None else (now - picture_checked).isoformat(),
        "variant": None, "set_id": 1, "product_type_id": 1,
    }


def priced(price, **extra):
    return {"status": "ok", "price": price, "tcgplayer_product_id": None, **extra}


REFUSED = {"status": "refused", "price": None, "reason": "HTTP 403"}


def run(products, markets, pending=None, db=None, driver=None, images=None):
    """
    Run update_prices. markets: one fetch_product_market_data result (or
    exception) per product. pending=False means product_price_pending is
    missing. images: {url: (bytes, fmt)}; anything else cannot be fetched.
    Returns (updated count or PriceRunError, db, create_driver mock).
    """
    db = db or FakeDb()
    held = None if pending is False else (pending or {})
    create = MagicMock(side_effect=driver) if isinstance(driver, Exception) else MagicMock(
        return_value=(driver or MagicMock(), None))
    with patch.object(main, "supabase", db), \
         patch.object(main, "fetch_products_needing_update", return_value=products), \
         patch.object(main, "create_driver", create), \
         patch.object(main, "fetch_product_market_data", side_effect=markets), \
         patch.object(main, "load_pending_prices", return_value=held), \
         patch.object(main, "fetch_validated_image", side_effect=lambda url, **kw: (images or {}).get(url)), \
         patch.object(main, "upload_image", side_effect=lambda data, fmt, pid: f"https://test.supabase.co/{pid}.{fmt}"):
        try:
            result = main.update_prices()
        except main.PriceRunError as e:
            result = e
    return result, db, create


class TestUpdatePrices:
    def test_history_row_is_written_before_products_update(self):
        result, db, _ = run([product(1)], [priced(110.0)])
        names = [(t, k) for t, k, _ in db.calls]
        assert names == [("product_price_history", "insert"), ("products", "update")]
        assert db.did("products", "update")[0]["usd_price"] == 110.0
        assert result == 1

    def test_a_visit_over_midnight_belongs_to_the_day_it_started(self):
        """Dated by the database, that day had no price and the next one a second visit."""
        now = datetime(2026, 12, 27, 23, 59, 58, tzinfo=timezone.utc)
        db, history = FakeDb(), main.HistoryWriter()
        listings = {"active_listings": 3, "total_quantity_available": 5, "lowest_listing_price": 9.0}
        with patch.object(main, "supabase", db), \
             patch.object(main, "fetch_product_market_data", return_value=priced(110.0, tcgplayer_product_id="1")), \
             patch.object(main, "fetch_listings_snapshot", return_value=listings):
            assert main._visit_price(product(1), MagicMock(), {}, history, now) == "priced"
            history.close()
        assert db.did("product_price_history", "insert")[0]["recorded_at"] == now.isoformat()
        assert db.did("products", "update")[0]["last_updated"] == now.isoformat()
        assert db.did("product_listings_history", "upsert")[0][0]["snapshot_date"] == "2026-12-27"

    def test_large_move_is_held_not_written(self):
        result, db, _ = run([product(1)], [priced(1000.0)])
        assert not db.did("product_price_history", "insert")
        assert not db.did("products", "update")
        assert db.did("product_price_pending", "upsert")[0]["usd_price"] == 1000.0
        assert result == 0

    def test_confirmed_move_is_written_and_pending_cleared(self):
        pending = {1: {"usd_price": 1000.0, "observed_at": datetime.now(timezone.utc) - timedelta(hours=4)}}
        _, db, _ = run([product(1)], [priced(1010.0)], pending=pending)
        assert db.did("products", "update")[0]["usd_price"] == 1010.0
        assert db.did("product_price_pending", "delete")

    def test_implausible_price_is_rejected(self):
        _, db, _ = run([product(1)], [priced(750_000.0)])
        assert db.calls == []

    def test_without_migration_0030_the_scraper_still_works(self):
        result, db, _ = run([product(1)], [priced(1000.0)], pending=False)
        assert db.did("products", "update")[0]["usd_price"] == 1000.0
        assert result == 1

    def test_a_stale_price_is_not_written_and_not_a_failure(self):
        stale = {"status": "stale", "price": None, "price_date": date(2026, 3, 29),
                 "no_sales_last_month": True}
        result, db, _ = run([product(1, price=None)], [stale])
        assert result == 0
        assert not db.did("product_price_history", "insert")
        assert not db.did("products", "update")
        assert len(db.did("product_sales_history", "upsert")[0]) == 29

    def test_one_broken_product_does_not_cost_the_others(self):
        result, db, _ = run([product(1), product(2), product(3)],
                            [RuntimeError("odd answer"), priced(110.0), priced(120.0)])
        assert result == 2

    def test_a_failed_products_update_is_retried(self):
        db = FakeDb()
        with patch.object(main, "supabase", db):
            table = MagicMock()
            table.update.return_value.eq.return_value.execute.side_effect = [RuntimeError("reset"), MagicMock()]
            with patch.object(db, "table", return_value=table):
                assert main._update_product_row(1, {"usd_price": 5.0}) is True


class TestRunStatus:
    """A run that collects nothing must not look like a success."""

    def test_nothing_collected_is_an_error(self):
        result, _, _ = run([product(1), product(2)], [REFUSED, REFUSED])
        assert isinstance(result, main.PriceRunError)
        assert "2 of 2" in str(result)

    def test_nothing_stored_is_an_error(self):
        result, _, _ = run([product(1)], [priced(110.0)], db=FakeDb(fail={("product_price_history", "insert")}))
        assert isinstance(result, main.PriceRunError)

    def test_a_few_refusals_are_not(self):
        result, _, _ = run([product(i) for i in range(1, 4)], [priced(110.0), REFUSED, priced(110.0)])
        assert result == 2

    def test_products_without_a_recent_price_are_not(self):
        """Six products never price; every quiet run would otherwise raise an alarm."""
        result, _, _ = run([product(1, price=None)], [{"status": "none", "price": None}])
        assert result == 0

    def test_a_block_stops_the_run(self):
        visits = [product(i) for i in range(1, 60)]
        result, _, _ = run(visits, [REFUSED] * main.MAX_CONSECUTIVE_REFUSALS)  # a further call would raise
        assert isinstance(result, main.PriceRunError)

    @pytest.mark.parametrize("answered", [11, 30])
    def test_a_block_partway_is_an_error_too(self, answered):
        """The products after the stop were never visited, so the share of refusals stays small."""
        due = [product(i) for i in range(1, 101)]
        result, _, _ = run(due, [priced(110.0)] * answered + [REFUSED] * main.MAX_CONSECUTIVE_REFUSALS)
        assert isinstance(result, main.PriceRunError)
        assert result.updated_count == answered
        assert f"{100 - answered - main.MAX_CONSECUTIVE_REFUSALS} of 100 products not visited" in str(result)

    def _jobs(self, rate=main.RateResult(stored=False, stale=False), prices=0, hook=None):
        with patch.object(main, "fetch_and_store_exchange_rate", return_value=rate), \
             patch.object(main, "update_prices",
                          **({"side_effect": prices} if isinstance(prices, Exception) else {"return_value": prices})), \
             patch.object(main, "trigger_site_revalidation", return_value=hook) as hook:
            return main.run_jobs_once(), hook

    @pytest.mark.parametrize("answer, ok", [
        (revalidate_hook.REFUSED, False), (revalidate_hook.FAILED, True), (revalidate_hook.SKIPPED, True)])
    def test_a_site_that_always_refuses_the_refresh_fails_the_run(self, answer, ok):
        assert self._jobs(prices=3, hook=answer)[0] is ok

    def test_run_jobs_once_reports_the_outcome(self):
        assert self._jobs(prices=3)[0] is True
        assert self._jobs(prices=RuntimeError("no database"))[0] is False
        assert self._jobs(rate=main.RateResult(stored=False, stale=True), prices=3)[0] is False

    def test_an_old_rate_that_was_only_stored_now_fails_the_run_and_refreshes_the_site(self):
        ok, hook = self._jobs(rate=main.RateResult(stored=True, stale=True))
        assert ok is False
        hook.assert_called_once()

    @pytest.mark.parametrize("visit, refreshed", [
        ({"status": "stale", "price": None, "sales_buckets":
          [{"product_id": 1, "bucket_date": "2026-12-23", "granularity": "day", "quantity_sold": 2}]}, True),
        ({"status": "none", "price": None}, False),
    ])
    def test_sales_of_a_product_without_a_price_refresh_the_site(self, visit, refreshed):
        with patch.object(main, "supabase", FakeDb()), \
             patch.object(main, "fetch_and_store_exchange_rate", return_value=main.RateResult(False, False)), \
             patch.object(main, "fetch_products_needing_update", return_value=[product(1, price=None)]), \
             patch.object(main, "fetch_product_market_data", return_value=visit), \
             patch.object(main, "trigger_site_revalidation") as hook:
            assert main.run_jobs_once() is True
        assert hook.called is refreshed

    LISTINGS = {"active_listings": 3, "total_quantity_available": 5, "lowest_listing_price": 9.0}

    def _listings(self, answers, db=None):
        """A run with good prices; answers: one listings snapshot, or the reason for a refusal, per product."""
        answers = iter(answers)

        def fetch(*args, refusals, **kwargs):
            found = next(answers)
            if isinstance(found, str):
                refusals.append(found)
                return None
            return found

        due = [product(i) for i in range(1, 5)]
        with patch.object(main, "fetch_listings_snapshot", side_effect=fetch):
            return run(due, [priced(110.0, tcgplayer_product_id=str(p["id"])) for p in due], db=db)[0]

    def test_listings_that_are_all_refused_fail_the_run(self):
        result = self._listings(["HTTP 500"] * 4)
        assert isinstance(result, main.PriceRunError)
        assert result.updated_count == 4  # the prices are stored all the same
        assert "4 of 4 listings snapshots were lost (4 refused by TCGplayer, 0 not stored)" in str(result)

    def test_listings_that_cannot_be_stored_fail_the_run(self):
        result = self._listings([self.LISTINGS] * 4, db=FakeDb(fail={("product_listings_history", "upsert")}))
        assert "4 of 4 listings snapshots were lost (0 refused by TCGplayer, 4 not stored)" in str(result)

    def test_one_refused_listing_does_not(self):
        assert self._listings([self.LISTINGS] * 3 + ["HTTP 500"]) == 4

    def test_products_without_listings_data_do_not(self):
        """TCGplayer answered, it only knows nothing about them."""
        assert self._listings([None] * 4) == 4

    @pytest.mark.parametrize("sold", [
        {"sales_buckets": [{"product_id": 1, "bucket_date": "2026-12-23", "granularity": "day", "quantity_sold": 2}]},
        {"no_sales_last_month": True},
    ])
    def test_sales_that_cannot_be_stored_fail_the_run(self, sold):
        result, _, _ = run([product(1)], [priced(110.0, **sold)],
                           db=FakeDb(fail={("product_sales_history", "upsert")}))
        assert isinstance(result, main.PriceRunError)
        assert "sales rows could not be stored" in str(result)

    def test_a_partial_run_still_refreshes_the_site(self):
        ok, hook = self._jobs(prices=main.PriceRunError("Chrome could not start", updated_count=40))
        assert ok is False
        hook.assert_called_once()


class TestWholeRun:
    """TCGplayer answers every request, but the answers hold (almost) nothing."""

    NONE = {"status": "none", "price": None, "tcgplayer_product_id": "1"}
    SOLD = {"bucket_date": "2026-12-23", "granularity": "day", "quantity_sold": 2}

    def _run(self, visits, due=None, db=None):
        """visits: (price or None, sales known, listings found) for each product."""
        due = due or [product(i) for i in range(1, len(visits) + 1)]
        markets = [
            {**(priced(p) if p else self.NONE), "tcgplayer_product_id": str(d["id"]),
             "sales_buckets": [{**self.SOLD, "product_id": d["id"]}] if sold else []}
            for d, (p, sold, _) in zip(due, visits)
        ]
        snapshots = [
            {"active_listings": n, "total_quantity_available": n, "lowest_listing_price": None} if n is not None else None
            for _, _, n in visits
        ]
        with patch.object(main, "fetch_listings_snapshot", side_effect=snapshots):
            return run(due, markets, db=db)[0]

    GOOD, NOTHING = (110.0, True, 3), (None, False, None)

    @staticmethod
    def _site(old, working):
        """A database whose products are `old` and `working` more that got a price today."""
        return FakeDb(rows={"products": old + [product(1000 + i, hours_ago=1) for i in range(working)]})

    def test_nothing_at_all_fails_the_run(self):
        result = self._run([self.NOTHING] * 12)
        assert str(result) == (
            "no new price for 12 of 12 products that had a recent price; "
            "no sales figures for 12 of 12 products that had a recent price; "
            "no listings for 12 of 12 products that had a recent price")

    @pytest.mark.parametrize("visit, named", [
        ((None, True, 3), "no new price"), ((1000.0, True, 3), "no new price"),  # 1000: held, not stored
        ((110.0, False, 3), "no sales figures"), ((110.0, True, None), "no listings"), ((110.0, True, 0), "no listings"),
    ])
    def test_each_kind_of_data_is_judged_by_itself(self, visit, named):
        result = self._run([visit] * 6 + [self.GOOD] * 6)
        assert str(result) == f"{named} for 6 of 12 products that had a recent price"
        assert self._run([visit] * 5 + [self.GOOD] * 7) in (7, 12)

    def test_too_few_products_say_nothing(self):
        assert self._run([self.NOTHING] * (main.MIN_PRODUCTS_TO_JUDGE - 1)) == 0

    def test_products_without_a_recent_price_do_not_count(self):
        old = [product(i, hours_ago=24 * 20) for i in range(1, 20)] + [product(i, price=None) for i in range(20, 40)]
        due = old + [product(99, hours_ago=24)]
        assert self._run([self.NOTHING] * 40, due=due, db=self._site(old[:19], working=58)) == 0

    def test_it_still_fails_after_weeks_without_a_price(self):
        """Two weeks in, no price is from the last 14 days; the runs must not turn good again."""
        due = [product(i, hours_ago=24 * 40 + i) for i in range(1, 13)]
        db = FakeDb(rows={"products": [{"last_updated": due[0]["last_updated"]}]})
        assert "no new price for 12 of 12" in str(self._run([self.NOTHING] * 12, due=due, db=db))

    @pytest.mark.parametrize("working", [1, 9, 57])
    def test_products_that_still_get_a_price_do_not_hide_the_rest(self, working):
        """With 57 working products a quarter of the site has gone quiet."""
        due = [product(i, hours_ago=24 * 15) for i in range(1, 20)]
        result = self._run([self.NOTHING] * 19, due=due, db=self._site(due, working))
        assert "no new price for 19 of 19" in str(result)

    def test_refusals_and_empty_answers_add_up(self):
        due = [product(i) for i in range(1, 13)]
        with patch.object(main, "MAX_CONSECUTIVE_REFUSALS", 99):
            result = run(due, [REFUSED] * 4 + [{"status": "none", "price": None}] * 4 + [priced(110.0)] * 4)[0]
        assert "no new price for 8 of 12" in str(result)

    def test_a_blocked_run_gives_its_reason_once(self):
        result = run([product(i) for i in range(1, 13)], [REFUSED] * 10)[0]
        assert "10 of 10 products could not be collected" in str(result)
        assert "recent price" not in str(result)

    def test_an_unreadable_date_of_the_newest_price_does_not_stop_the_run(self):
        with patch.object(main, "supabase", MagicMock(table=MagicMock(side_effect=RuntimeError("reset")))):
            since = main.oldest_recent_price()
        assert timedelta(days=13) < datetime.now(timezone.utc) - since < timedelta(days=15)


class TestDatabaseOutage:
    """The database accepts connections and never answers, or answers 5xx."""

    SOLD = {"granularity": "day", "quantity_sold": 2}

    def _due(self, count, sales_days=3):
        due = [product(i) for i in range(1, count + 1)]
        return due, [
            priced(110.0, sales_buckets=[{**self.SOLD, "product_id": p["id"], "bucket_date": f"2026-12-{day:02}"}
                                         for day in range(1, sales_days + 1)])
            for p in due]

    def test_the_run_stops_and_says_why(self):
        due, markets = self._due(60)
        db = FakeDb(away=lambda tried: tried.count(("product_price_history", "insert")) > 20)
        result, db, _ = run(due, markets, db=db)
        assert isinstance(result, main.PriceRunError) and result.updated_count == 20
        assert ("the database is failing: 10 products in a row not stored, 30 of 60 products not visited"
                in str(result))
        # One request per product and one last try for the sales, not one for each row.
        assert len(db.tried) - db.tried.index(("product_price_history", "insert")) < 60
        assert db.tried[-11:] == [("product_price_history", "insert")] * 10 + [("product_sales_history", "upsert")]

    def test_a_short_outage_costs_only_the_products_of_that_time(self):
        due, markets = self._due(40)
        db = FakeDb(away=lambda tried: 15 < len(tried) <= 22)
        with patch.object(main, "MIN_PRODUCTS_TO_JUDGE", 1000):  # these products have no listings
            result, db, _ = run(due, markets, db=db)
        assert 33 <= result < 40
        stored = {(row["product_id"], row["bucket_date"]) for batch in db.did("product_sales_history", "upsert")
                  for row in batch}
        assert len(stored) == 40 * 3  # what failed once was sent again

    def test_what_an_outage_piled_up_is_sent_in_parts(self):
        history = main.HistoryWriter()
        history.add_sales([{**self.SOLD, "product_id": i, "bucket_date": "2026-12-01"} for i in range(1200)])
        with patch.object(main, "supabase", FakeDb()) as db:
            history.close()
        assert [len(batch) for batch in db.did("product_sales_history", "upsert")] == [500, 500, 200]
        assert (history.sales_written, history.sales_failed) == (1200, 0)

    @pytest.mark.parametrize("last_tries_fail, stored", [(1, True), (2, False)])
    def test_the_last_batch_gets_a_second_try(self, last_tries_fail, stored):
        due, markets = self._due(2)
        db = FakeDb(away=lambda tried: tried[-1][0] == "product_sales_history"
                    and tried.count(tried[-1]) <= last_tries_fail)
        result, db, _ = run(due, markets, db=db)
        assert bool(db.did("product_sales_history", "upsert")) is stored
        assert (result == 2) if stored else ("6 of 6 sales rows could not be stored" in str(result))

    def test_a_batch_with_one_bad_row_still_loses_only_that_row(self):
        rows = [{**self.SOLD, "product_id": 1, "bucket_date": f"2026-12-0{day}"} for day in (1, 2, 3)]

        def upsert(payload, **_):
            bad = rows[1] in payload if isinstance(payload, list) else payload == rows[1]
            error = APIError({"code": "23514", "message": "violates check constraint"})
            return MagicMock(execute=MagicMock(side_effect=error if bad else None))

        with patch.object(main, "supabase") as sb:
            sb.table.return_value.upsert.side_effect = upsert
            assert main._flush_sales_history_batch(rows) == (2, 1)

    def test_the_next_run_of_the_loop_asks_for_a_missing_table_again(self):
        """In `python main.py` one such answer used to end the sales and listings figures for good."""
        main._volume_tables_missing = True  # what the run before was told
        sales = [{**self.SOLD, "product_id": 1, "bucket_date": "2026-12-01"}]
        _, db, _ = run([product(1)], [priced(110.0, sales_buckets=sales)])
        assert db.did("product_sales_history", "upsert") == [sales]

    def test_the_client_gives_up_after_30_seconds(self):
        client = database.connect("https://test.supabase.co", "test-key")
        assert client.postgrest.session.timeout == httpx.Timeout(30)

    @pytest.mark.parametrize("error, passes", [
        (httpx.ReadTimeout("slow"), True), (httpx.ConnectError("refused"), True),
        (APIError({"code": "522", "message": "error code: 522"}), True),
        (APIError({"code": "57014", "message": "canceling statement due to statement timeout"}), True),
        (APIError({"code": "PGRST003", "message": "Timed out acquiring connection"}), True),
        (APIError({"message": "The upstream server is timing out"}), True),
        (APIError({"message": "Invalid API key"}), False),
        (APIError({"code": "23505", "message": "duplicate key value"}), False),
        (APIError({"code": "404", "message": "Not Found"}), False),
        (RuntimeError("odd"), False),
    ])
    def test_which_failures_pass(self, error, passes):
        assert database.is_passing_failure(error) is passes


class TestExitPaths:
    SALES = [{"product_id": 1, "bucket_date": "2026-09-27", "granularity": "day", "quantity_sold": 2}]

    @pytest.mark.parametrize("exc", [SystemExit(143), KeyboardInterrupt()])
    def test_buffered_rows_are_flushed_when_the_run_is_stopped(self, exc):
        with patch.object(main, "_flush_sales_history_batch", return_value=(1, 0)) as flush, \
             pytest.raises(type(exc)):
            run([product(1), product(2)], [priced(110.0, sales_buckets=self.SALES), exc])
        flush.assert_called_once_with(self.SALES)

    def test_flush_happens_once_on_a_normal_run(self):
        with patch.object(main, "_flush_sales_history_batch", return_value=(1, 0)) as flush:
            run([product(1)], [priced(110.0, sales_buckets=self.SALES)])
        flush.assert_called_once()

    def test_a_stop_in_the_middle_of_a_flush_loses_nothing(self):
        """SystemExit out of the request; the last flush sends the same rows again."""
        with patch.object(main, "_flush_sales_history_batch", side_effect=[SystemExit(143), (1, 0)]) as flush, \
             patch.object(main, "HISTORY_FLUSH_EVERY", 1), pytest.raises(SystemExit):
            run([product(1)], [priced(110.0, sales_buckets=self.SALES)])
        assert [call.args[0] for call in flush.call_args_list] == [self.SALES, self.SALES]

    @pytest.fixture
    def stop_handlers(self):
        previous = {number: signal.getsignal(number) for number in (signal.SIGINT, signal.SIGTERM)}
        main.install_stop_handlers()
        yield
        for number, handler in previous.items():
            signal.signal(number, handler)

    @pytest.mark.parametrize("second", [signal.SIGINT, signal.SIGTERM])
    @pytest.mark.parametrize("first, exc", [(signal.SIGINT, KeyboardInterrupt), (signal.SIGTERM, SystemExit)])
    def test_a_second_signal_does_not_cut_off_the_clean_up(self, stop_handlers, first, exc, second):
        """`timeout --foreground` passes on the Ctrl-C that the terminal has already sent to main.py."""
        visits = iter([lambda: priced(110.0, sales_buckets=self.SALES), lambda: os.kill(os.getpid(), first)])

        def flush(batch):
            os.kill(os.getpid(), second)
            stored.extend(batch)
            return len(batch), 0

        stored = []
        with patch.object(main, "_flush_sales_history_batch", side_effect=flush), pytest.raises(exc):
            run([product(1), product(2)], lambda *_args, **_kwargs: next(visits)())
        assert stored == self.SALES

    def test_sigterm_becomes_system_exit(self, stop_handlers):
        with pytest.raises(SystemExit) as info:
            os.kill(os.getpid(), signal.SIGTERM)
        assert info.value.code == 128 + signal.SIGTERM

    @pytest.mark.parametrize("first, exc", [(signal.SIGINT, KeyboardInterrupt), (signal.SIGTERM, SystemExit)])
    @pytest.mark.parametrize("sold, new_rate, refreshed", [(True, False, True), (False, True, True), (False, False, False)])
    def test_a_stopped_run_shows_what_it_has_stored(self, stop_handlers, first, exc, sold, new_rate, refreshed):
        visits = iter([lambda: priced(110.0, sales_buckets=self.SALES if sold else []),
                       lambda: os.kill(os.getpid(), first)])
        with patch.object(main, "supabase", FakeDb()), \
             patch.object(main, "fetch_and_store_exchange_rate", return_value=main.RateResult(new_rate, False)), \
             patch.object(main, "fetch_products_needing_update", return_value=[product(1), product(2)]), \
             patch.object(main, "fetch_product_market_data", side_effect=lambda *_a, **_k: next(visits)()), \
             patch.object(main, "trigger_site_revalidation") as hook, pytest.raises(exc) as info:
            main.run_jobs_once()
        assert hook.called is refreshed
        assert exc is KeyboardInterrupt or info.value.code == 128 + first

    @pytest.mark.parametrize("first, exc", [(signal.SIGINT, KeyboardInterrupt), (signal.SIGTERM, SystemExit)])
    def test_a_second_ctrl_c_ends_the_refresh(self, stop_handlers, first, exc, monkeypatch):
        reached = []
        # The copy of the first signal that `timeout` passes on, before the call: it does not count.
        monkeypatch.setattr(main.time, "sleep", lambda seconds: os.kill(os.getpid(), signal.SIGINT))

        def refresh():
            reached.append("called")
            os.kill(os.getpid(), signal.SIGINT)
            reached.append("still waiting for the website")

        with patch.object(main, "fetch_and_store_exchange_rate", return_value=main.RateResult(True, False)), \
             patch.object(main, "update_prices", side_effect=lambda history: os.kill(os.getpid(), first)), \
             patch.object(main, "trigger_site_revalidation", side_effect=refresh), pytest.raises(exc) as info:
            main.run_jobs_once()
        assert reached == ["called"]
        assert exc is KeyboardInterrupt or info.value.code == 128 + first
        os.kill(os.getpid(), signal.SIGINT)  # the copy of the second one

    def test_a_run_started_with_ctrl_c_ignored_keeps_ignoring_it(self):
        """A script's `python main.py &`: Ctrl-C is meant for what runs in front."""
        previous = {number: signal.getsignal(number) for number in (signal.SIGINT, signal.SIGTERM)}
        try:
            signal.signal(signal.SIGINT, signal.SIG_IGN)
            main.install_stop_handlers()
            assert signal.getsignal(signal.SIGINT) is signal.SIG_IGN
        finally:
            for number, handler in previous.items():
                signal.signal(number, handler)


# --------------------------------------------------------------------------- #
# Pictures and Chrome
# --------------------------------------------------------------------------- #
CDN = "https://tcgplayer-cdn.tcgplayer.com/product/"


class Page:
    """A scripted browser page: {css selector: [(src, srcset), ...]}."""

    def __init__(self, images=None, error=None):
        self.images, self.error = images or {}, error

    def get(self, url):
        if self.error:
            raise self.error

    def execute_script(self, script):
        pass

    def quit(self):
        pass

    def find_elements(self, by, selector):
        found = []
        for src, srcset in self.images.get(selector, []):
            element = MagicMock()
            element.get_attribute.side_effect = {"src": src, "srcset": srcset}.get
            found.append(element)
        return found


class TestPictures:
    def test_prices_never_start_chrome(self):
        result, _, create = run([product(1)], [priced(110.0)])
        create.assert_not_called()
        assert result == 1

    def test_the_picture_comes_straight_from_the_product_id(self):
        due = product(1, picture_checked=None, image=None)
        _, db, create = run([due], [priced(110.0)], images={f"{CDN}240001_in_1000x1000.jpg": (PNG, "png")})
        create.assert_not_called()
        assert db.did("products", "update")[1]["image_url"] == "https://test.supabase.co/1.png"

    def test_chrome_that_cannot_start_costs_no_price(self):
        result, db, create = run(
            [product(1, picture_checked=None), product(2, picture_checked=None)],
            [priced(110.0), priced(120.0)], driver=RuntimeError("session not created"))
        assert [p["usd_price"] for p in db.did("products", "update")] == [110.0, 120.0]
        create.assert_called_once()  # not once per product
        assert isinstance(result, main.PriceRunError) and result.updated_count == 2

    def test_a_page_that_hangs_costs_no_price(self):
        due = product(1, picture_checked=None, image=None)
        result, db, _ = run([due], [priced(110.0)], driver=Page(error=TimeoutException("slow")))
        assert db.did("products", "update")[0]["usd_price"] == 110.0
        assert result == 1

    def test_another_products_picture_is_never_taken(self):
        page = Page({".swiper img": [(f"{CDN}999999_in_200x200.jpg", None)],
                     "img[src*='tcgplayer-cdn.tcgplayer.com/product']": [(f"{CDN}2400011_in_200x200.jpg", None)]})
        _, db, _ = run([product(1, picture_checked=timedelta(days=31))], [priced(110.0)], driver=page)
        assert not any("image_url" in p for p in db.did("products", "update"))

    def test_the_largest_own_picture_on_the_page_wins(self):
        page = Page({".swiper img": [
            (f"{CDN}240001_in_200x200.jpg",
             f"{CDN}240001_in_200x200.jpg 200w, {CDN}240001_in_800x800.jpg 800w, {CDN}7_in_1000x1000.jpg 1000w")]})
        assert main.find_picture_on_page(page, "u", "240001") == f"{CDN}240001_in_800x800.jpg"

    @pytest.mark.parametrize("url, belongs", [
        (f"{CDN}240001_in_1000x1000.jpg", True),
        ("https://product-images.tcgplayer.com/fit-in/437x437/240001.jpg", True),
        (f"{CDN}2400019_in_1000x1000.jpg", False),
        (f"{CDN}1240001_in_1000x1000.jpg", False),
        ("https://ads.example.com/240001.jpg", False),
        ("http://tcgplayer-cdn.tcgplayer.com/product/240001.jpg", False),
        ("data:image/png;base64,AAAA", False),
        (None, False),
    ])
    def test_picture_belongs_to_product(self, url, belongs):
        assert main.picture_belongs_to_product(url, "240001") is belongs

    def test_an_unchanged_picture_is_not_uploaded_again(self):
        due = product(1, picture_checked=timedelta(days=31))
        direct = f"{CDN}240001_in_1000x1000.jpg"
        _, db, _ = run([due], [priced(110.0)], images={direct: (PNG, "png"), STORED: (PNG, "png")})
        assert list(db.did("products", "update")[1]) == ["last_image_update"]
        _, db, _ = run([due], [priced(110.0)], images={direct: (OTHER_PNG, "png"), STORED: (PNG, "png")})
        assert "image_url" in db.did("products", "update")[1]

    def test_a_good_stored_picture_survives_a_failed_upload(self):
        due = product(1, picture_checked=timedelta(days=31))
        with patch.object(main, "fetch_validated_image", return_value=(PNG, "png")), \
             patch.object(main, "upload_image", return_value=None):
            stored = main.refresh_picture({**due, "image_url": STORED + "?old"}, "240001", MagicMock(), NOW)
            missing = main.refresh_picture({**due, "image_url": None}, "240001", MagicMock(), NOW)
        assert "image_url" not in stored
        assert missing["image_url"] == f"{CDN}240001_in_1000x1000.jpg"

    @pytest.mark.parametrize("small_fails, built, uploads, stored", [
        (True, b"webp", [], False), (False, b"webp", ["products/1_thumb.webp", "products/1.png"], True),
        (False, None, ["products/1.png"], True),  # a picture without a small version is still a picture
    ])
    def test_the_small_picture_goes_first(self, small_fails, built, uploads, stored, caplog):
        """
        When only the small one failed, every later check found the large one
        unchanged, and the lists kept the old artwork.
        """
        done = []

        def upload(path, data, options):
            if small_fails and "_thumb" in path:
                raise RuntimeError("500")
            done.append(path)
            return {"Key": path}

        with patch.object(main, "supabase") as sb, patch.object(main, "build_thumbnail", return_value=built):
            bucket = sb.storage.from_.return_value
            bucket.upload.side_effect = upload
            bucket.get_public_url.return_value = "https://test.supabase.co/1.png"
            url = main.upload_image(PNG, "png", 1)
        assert done == uploads and bool(url) is stored
        assert ("could not be stored" in caplog.text) is small_fails

    def test_one_visit_per_product_per_day(self):
        """Cron every 4 h for 10 days, with the due query applied as SQL would."""
        rows = [product(i, hours_ago=0) for i in range(1, 4)]
        start = datetime.now(timezone.utc)
        for row in rows:
            row["last_updated"] = row["last_image_update"] = start.isoformat()
        visits, checks = [], []
        for slot in range(1, 61):
            now = start.replace(minute=0, second=0, microsecond=0) + timedelta(hours=4 * slot)
            for row in rows:
                if main.parse_timestamp(row["last_updated"]) < main.start_of_utc_day(now):
                    visits.append((row["id"], now.date()))
                    if main.picture_is_due(row, now):
                        checks.append(row["id"])
                    row["last_updated"] = now.isoformat()
        assert len(visits) == len(set(visits)) >= 27
        assert checks == []

    def test_the_due_query_ignores_routine_picture_checks(self):
        with patch.object(main, "supabase") as sb:
            sb.table.return_value.select.return_value.or_.return_value.order.return_value \
                .range.return_value.execute.return_value.data = []
            main.fetch_products_needing_update(NOW)
            or_filter = sb.table.return_value.select.return_value.or_.call_args.args[0]
        assert "last_image_update.lt" not in or_filter


class TestCreateDriver:
    def _create(self, euid, extra_env=None, chrome_error=None):
        env = {"PATH": "/usr/bin", "HOME": "/home/scraper",
               "SUPABASE_SERVICE_ROLE_KEY": "sb_secret_x", "SMTP_PASS": "p",
               "REVALIDATE_SECRET": "r", "SHOPIFY_ADMIN_API_TOKEN": "shpat", **(extra_env or {})}
        with patch.dict(os.environ, env, clear=True), \
             patch.object(main.platform, "system", return_value="Linux"), \
             patch.object(main.os, "geteuid", return_value=euid, create=True), \
             patch.object(main, "ChromeDriverManager") as cdm, \
             patch.object(main, "Service") as service, \
             patch.object(main.webdriver, "Chrome", side_effect=chrome_error) as chrome:
            cdm.return_value.install.return_value = "/tmp/chromedriver"
            driver, _ = main.create_driver()
        return driver, chrome.call_args.kwargs["options"].arguments, service

    def test_only_root_or_the_override_disable_the_sandbox(self):
        assert "--no-sandbox" not in self._create(euid=1000)[1]
        assert "--no-sandbox" in self._create(euid=0)[1]
        assert "--no-sandbox" in self._create(euid=1000, extra_env={"POKEFIN_CHROME_NO_SANDBOX": "1"})[1]

    def test_driver_env_has_no_secrets(self):
        env = self._create(euid=1000)[2].call_args.kwargs["env"]
        assert env == {"PATH": "/usr/bin", "HOME": "/home/scraper"}

    def test_scrubbed_env_is_never_empty(self):
        assert main.scrubbed_browser_env({"SUPABASE_URL": "x"}) == {"PATH": os.defpath}

    def test_the_driver_download_has_a_time_limit(self):
        """A network that went silent here held the run, and its lock, for good."""
        with patch.object(main, "WDMDownloadManager", wraps=main.WDMDownloadManager) as manager:
            self._create(euid=1000)
        client = manager.call_args.args[0]
        with patch("webdriver_manager.core.http.requests.get", return_value=MagicMock(status_code=200)) as get:
            client.get("https://googlechromelabs.github.io/x.json")
        assert get.call_args.kwargs["timeout"] == main.DRIVER_DOWNLOAD_TIMEOUT_SECONDS

    def test_page_load_timeout_is_set(self):
        driver = self._create(euid=1000)[0]
        driver.set_page_load_timeout.assert_called_once_with(30)

    def test_a_failed_start_leaves_nothing_behind(self):
        with patch.object(main, "cleanup_driver") as cleanup, pytest.raises(RuntimeError):
            self._create(euid=1000, chrome_error=RuntimeError("no"))
        cleanup.assert_called_once()


# --------------------------------------------------------------------------- #
# Image fetch and thumbnails (F136)
# --------------------------------------------------------------------------- #
def http_response(status=200, headers=None, chunks=(PNG,)):
    response = MagicMock(status_code=status,
                         headers=headers if headers is not None else {"Content-Type": "image/png"})
    response.iter_content.return_value = list(chunks)
    context = MagicMock()
    context.__enter__.return_value = response
    context.__exit__.return_value = False
    return context


class TestFetchValidatedImage:
    URL = "https://product-images.tcgplayer.com/a.png"

    def test_disallowed_host_is_refused_without_a_request(self):
        with patch.object(main.requests, "get") as get:
            assert main.fetch_validated_image("https://169.254.169.254/latest/meta-data") is None
            assert main.fetch_validated_image("https://evil.example.com/a.png") is None
        get.assert_not_called()

    def test_private_address_is_refused(self):
        with patch.object(main, "_ip_is_safe", return_value=False), \
             patch.object(main.requests, "get") as get:
            assert main.fetch_validated_image(self.URL) is None
        get.assert_not_called()

    def test_extra_host_is_allowed_and_session_is_used(self):
        session = MagicMock()
        session.get.return_value = http_response()
        with patch.object(main, "_ip_is_safe", return_value=True):
            got = main.fetch_validated_image(STORED, extra_allowed_hosts=("test.supabase.co",), session=session)
        assert got == (PNG, "png")
        assert session.get.call_args.kwargs["allow_redirects"] is False
        assert session.get.call_args.kwargs["stream"] is True

    @pytest.mark.parametrize("response", [
        http_response(status=302, headers={"Location": "http://127.0.0.1/"}),
        http_response(headers={"Content-Type": "text/html"}),
        http_response(headers={"Content-Type": "image/png", "Content-Length": str(9 * 1024 * 1024)}),
        http_response(chunks=[b"\x89PNG\r\n\x1a\n" + b"\x00" * (5 * 1024 * 1024)] * 2),
        http_response(chunks=[b"<svg>" + b"\x00" * 2000]),
        http_response(chunks=[b"\x89PNG\r\n\x1a\n" + b"\x00" * 10]),
    ])
    def test_bad_responses_are_refused(self, response):
        with patch.object(main, "_ip_is_safe", return_value=True), \
             patch.object(main.requests, "get", return_value=response):
            assert main.fetch_validated_image(self.URL) is None

    def test_oversized_thumbnail_source_is_refused_before_decoding(self):
        import io
        from PIL import Image
        buf = io.BytesIO()
        Image.new("RGB", (40, 40), (255, 0, 0)).save(buf, format="PNG")
        assert main.build_thumbnail(buf.getvalue()) is not None
        with patch.object(main, "THUMBNAIL_MAX_SOURCE_PIXELS", 1000):  # 40 x 40 = 1600
            assert main.build_thumbnail(buf.getvalue()) is None

    def test_thumbnail_backfill_uses_the_guarded_fetch(self):
        import backfill_thumbnails
        rows = [{"id": 1, "image_url": "http://169.254.169.254/latest/meta-data"}]
        with patch.object(backfill_thumbnails, "fetch_products_with_images", return_value=rows), \
             patch.object(backfill_thumbnails, "SUPABASE_URL", "https://test.supabase.co"), \
             patch.object(main, "fetch_validated_image", return_value=None) as guarded, \
             patch.object(main, "upload_thumbnail") as upload, \
             patch.object(sys, "argv", ["backfill_thumbnails.py", "--force"]):
            assert backfill_thumbnails.main() == 1  # the one picture it had was refused
        assert guarded.call_args.kwargs["extra_allowed_hosts"] == ("test.supabase.co",)
        upload.assert_not_called()


def test_dead_code_is_gone():
    source = open(os.path.join(REPO_ROOT, "main.py"), encoding="utf-8").read()
    for name in ("import uuid", "price_monitor", "_flush_price_history_batch", "BeautifulSoup"):
        assert name not in source


if __name__ == "__main__":
    pytest.main([__file__, "-v"])
