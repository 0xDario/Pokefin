#!/usr/bin/env python3
"""
Unit tests for backfill_sales_volume.py range handling.

Run with: python -m pytest tests/test_backfill_sales_volume.py -v
"""
import sys
from unittest.mock import MagicMock, patch

import pytest

# Mock external dependencies before importing the script
sys.modules['secretsFile'] = MagicMock()
sys.modules['secretsFile'].SUPABASE_URL = 'https://test.supabase.co'
sys.modules['secretsFile'].SUPABASE_KEY = 'test-key'

with patch('supabase.create_client', return_value=MagicMock()):
    import backfill_historical_prices as bhp
    import backfill_sales_volume as bsv


def _bucket(date, qty="1"):
    return {"bucketStartDate": date, "quantitySold": qty, "transactionCount": qty,
            "lowSalePrice": "10", "highSalePrice": "12", "marketPrice": "11"}


def _payload(buckets):
    return {"result": [{"variant": "Normal", "language": "English", "buckets": buckets}]}


def _run(responses):
    """responses: dict range_key -> return value of fetch_price_history_json."""
    with patch.object(bsv, 'fetch_price_history_json',
                      side_effect=lambda session, product_id, range_key, **kw: responses[range_key]):
        return bsv.extract_sales_history_api("123", 7, session=MagicMock())


class TestExtractSalesHistoryApi:
    def test_both_ranges_with_buckets(self):
        rows, ok = _run({"annual": _payload([_bucket("2026-11-16")]),
                         "month": _payload([_bucket("2026-11-17")])})
        assert ok is True
        assert {r["granularity"] for r in rows} == {"week", "day"}

    def test_empty_month_result_is_complete_not_failure(self):
        """No sales in the last 30 days: TCGPlayer answers 200 with result []."""
        rows, ok = _run({"annual": _payload([_bucket("2026-10-12")]),
                         "month": {"result": []}})
        assert ok is True
        assert [r["granularity"] for r in rows] == ["week"]

    def test_empty_results_on_both_ranges_is_complete_with_no_rows(self):
        rows, ok = _run({"annual": {"result": []}, "month": {"result": None}})
        assert ok is True
        assert rows == []

    def test_a_day_without_a_count_does_not_replace_a_stored_one(self):
        rows, ok = _run({"annual": {"result": []},
                         "month": _payload([_bucket("2026-11-16", None), _bucket("2026-11-17")])})
        assert ok is True
        assert [r["bucket_date"] for r in rows] == ["2026-11-17"]

    def test_failed_request_still_marks_incomplete(self):
        rows, ok = _run({"annual": _payload([_bucket("2026-11-16")]), "month": None})
        assert ok is False
        assert len(rows) == 1


def _answered(body):
    session = MagicMock()
    session.get.return_value = MagicMock(status_code=200, json=lambda: body)
    return session


@pytest.mark.parametrize("script, value_key", [(bsv, "quantitySold"), (bhp, "marketPrice")])
class TestAnswerWithoutTheUsualShape:
    """HTTP 200 is not enough: "nothing sold" must be said, not concluded from a body nobody can read."""

    @pytest.mark.parametrize("body", [
        {"error": "gone"},
        ["result"],
        {"result": {"buckets": []}},
        {"result": ["gone"]},
        {"result": [{"variant": "Normal", "language": "English"}]},
        {"result": [{"buckets": {"2026-11-16": 1}}]},
        {"result": [{"buckets": [{"startDate": "2026-11-16", "marketPrice": "1", "quantitySold": "1"}]}]},
        {"result": [{"buckets": [{"bucketStartDate": "16/11/2026", "marketPrice": "1", "quantitySold": "1"}]}]},
        {"result": [{"buckets": [{"bucketStartDate": "2026-11-16", "market": "1", "sold": "1"}]}]},
    ])
    def test_it_is_a_failed_request(self, script, value_key, body):
        assert script.fetch_price_history_json(_answered(body), "1", "month") is None
        fetch = script.extract_sales_history_api if script is bsv else script.extract_historical_prices_api
        args = {"product_id": "1", "session": _answered(body)}
        assert fetch(**args, **({"db_product_id": 7} if script is bsv else {})) == ([], False)

    @pytest.mark.parametrize("result", [
        None, [], [{"buckets": []}], [{"buckets": None}],
        [{"buckets": [{"bucketStartDate": "2026-11-16", "marketPrice": None, "quantitySold": None}]}],
    ])
    def test_nothing_sold_is_an_answer(self, script, value_key, result):
        assert script.fetch_price_history_json(_answered({"result": result}), "1", "month") == {"result": result}


class TestRateLimiter:
    def test_error_backoff_is_capped(self):
        limiter = bsv.RateLimiter()
        limiter.consecutive_errors = 20
        limiter.last_request_time = 1000.0
        with patch('time.time', return_value=1000.0), patch('time.sleep') as sleep:
            limiter.wait()

        waited = sleep.call_args[0][0]
        cap = bsv.RATE_LIMIT_CONFIG['max_backoff']
        assert cap < waited <= bsv.RATE_LIMIT_CONFIG['max_delay'] + cap


class TestBackfillSalesVolumeLoop:
    """backfill_sales_volume end to end with Supabase, TCGplayer and sleeps mocked."""

    ROWS = [{"product_id": 1, "bucket_date": "2026-11-16", "granularity": "week"}]

    def _run(self, answers, tmp_path, stored=(1, 0), **kwargs):
        """answers: {product id: (rows, whether every range answered)}. Returns (finished, products asked)."""
        products = [{"id": i, "url": f"https://www.tcgplayer.com/product/{i}", "variant": None, "sets": None}
                    for i in answers]
        asked = []

        def extract(db_product_id, **kw):
            asked.append(db_product_id)
            return answers[db_product_id]

        with patch.object(bsv, "fetch_products_paginated", return_value=products), \
             patch.object(bsv, "extract_sales_history_api", side_effect=extract), \
             patch.object(bsv, "batch_upsert_sales_history", return_value=stored), \
             patch.object(bsv, "_create_session", return_value=MagicMock()), \
             patch("time.sleep"):
            finished = bsv.backfill_sales_volume(checkpoint_file=str(tmp_path / "checkpoint.json"), **kwargs)
        return finished, list(dict.fromkeys(asked))

    def test_a_good_run_is_complete(self, tmp_path, caplog):
        with caplog.at_level("INFO"):
            finished, _ = self._run({1: (self.ROWS, True), 2: ([], True)}, tmp_path)
        assert finished is True
        assert "backfill complete" in caplog.text

    def test_one_failed_product_is_not_a_complete_run(self, tmp_path, caplog):
        with caplog.at_level("INFO"):
            finished, _ = self._run({1: (self.ROWS, True), 2: ([], False)}, tmp_path)
        assert finished is False
        assert "1 product(s) failed: 2" in caplog.text
        assert "backfill complete" not in caplog.text

    def test_a_blocked_run_stops_after_five_products(self, tmp_path, caplog):
        finished, asked = self._run({i: ([], False) for i in range(20, 27)}, tmp_path, end_idx=7)
        assert finished is False
        assert asked == [20, 21, 22, 23, 24]
        assert "2 of 7 products not visited" in caplog.text
        assert "backfill_sales_volume.py --forward --resume" in caplog.text

    def test_a_database_that_stores_nothing_stops_the_run_too(self, tmp_path):
        finished, asked = self._run({i: (self.ROWS, True) for i in range(1, 9)}, tmp_path, stored=(0, 1))
        assert finished is False
        assert len(asked) == 5

    def test_failures_that_are_not_in_a_row_do_not_stop_it(self, tmp_path):
        finished, asked = self._run({i: (self.ROWS, i % 5 == 0) for i in range(1, 13)}, tmp_path)
        assert finished is False
        assert len(asked) == 12
