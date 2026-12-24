#!/usr/bin/env python3
"""
Tests for the Bank of Canada exchange-rate job in main.py: the Valet JSON API,
one row per observation date, and a warning when the rate stops updating.

Run with: python -m pytest tests/test_exchange_rate.py -v
"""
import logging
import sys
from datetime import date, datetime, timezone
from unittest.mock import MagicMock, patch

import pytest

# Mock external dependencies before importing main
sys.modules['secretsFile'] = MagicMock()
sys.modules['secretsFile'].SUPABASE_URL = 'https://test.supabase.co'
sys.modules['secretsFile'].SUPABASE_KEY = 'test-key'

import main  # noqa: E402


def valet_session(payload, status=200):
    response = MagicMock(status_code=status)
    response.json.return_value = payload
    response.raise_for_status.side_effect = None if status == 200 else Exception(f"HTTP {status}")
    session = MagicMock()
    session.get.return_value = response
    return session


class TestValetClient:
    def test_takes_the_newest_usable_observation(self):
        session = valet_session({"observations": [
            {"d": "2026-09-28", "FXUSDCAD": {"v": "1.3610"}},
            {"d": "2026-09-30", "FXUSDCAD": {"v": "1.3702"}},
            {"d": "2026-09-29", "FXUSDCAD": {"v": "1.3650"}},
            {"d": "2026-10-01", "FXUSDCAD": {}},              # not published yet
            {"d": "2026-10-02", "FXUSDCAD": {"v": "13.70"}},  # outside the sanity band
        ]})
        assert main.fetch_latest_boc_usd_cad(session=session) == (date(2026, 9, 30), 1.3702)
        assert session.get.call_args.args[0] == \
            "https://www.bankofcanada.ca/valet/observations/FXUSDCAD/json"

    @pytest.mark.parametrize("payload", [
        {"observations": [{"d": "2026-09-30", "FXUSDCAD": {}}]},
        {"observations": []},
        {"message": "series not found"},
        ["not a dict"],
    ])
    def test_raises_without_a_usable_observation(self, payload):
        with pytest.raises(ValueError):
            main.fetch_latest_boc_usd_cad(session=valet_session(payload))


class TestBusinessDays:
    @pytest.mark.parametrize("earlier, later, expected", [
        (date(2026, 9, 25), date(2026, 9, 29), 2),   # Fri to Tue
        (date(2026, 9, 25), date(2026, 9, 27), 0),   # Fri to Sun
        (date(2026, 9, 25), date(2026, 10, 1), 4),   # Fri to Thu
        (date(2026, 9, 25), date(2026, 10, 2), 5),   # Fri to next Fri
        (date(2026, 9, 30), date(2026, 9, 30), 0),
        (date(2026, 9, 30), date(2026, 9, 29), 0),
    ])
    def test_counts_weekdays_after_the_first_date(self, earlier, later, expected):
        assert main.business_days_between(earlier, later) == expected


def job(fetched, stored=(), today=date(2026, 10, 1)):
    """Run the job against a fake exchange_rates table holding `stored` dates."""
    table = MagicMock()
    window = {}
    table.select.return_value.gte.side_effect = lambda col, day: window.update(day=day) or table.gte_step
    table.gte_step.lt.return_value.limit.return_value.execute.side_effect = lambda: MagicMock(
        data=[{"id": 1}] if window["day"] in stored else [])
    table.select.return_value.order.return_value.limit.return_value.execute.return_value.data = [
        {"recorded_at": f"{day}T00:00:00"} for day in sorted(stored, reverse=True)[:1]]
    clock = MagicMock(wraps=datetime)
    clock.now.return_value = datetime(today.year, today.month, today.day, 12, tzinfo=timezone.utc)
    source = {"side_effect": fetched} if isinstance(fetched, Exception) else {"return_value": fetched}
    with patch.object(main, "supabase") as sb, patch.object(main, "datetime", clock), \
         patch.object(main, "fetch_latest_boc_usd_cad", **source):
        sb.table.return_value = table
        return main.fetch_and_store_exchange_rate(), table


class TestFetchAndStoreExchangeRate:
    def test_stores_a_new_date(self):
        result, table = job((date(2026, 9, 30), 1.3702), stored={"2026-09-29"})
        assert result == (True, False)
        table.insert.assert_called_once_with({"usd_to_cad": 1.3702, "recorded_at": "2026-09-30T00:00:00"})

    def test_skips_a_date_already_stored(self):
        result, table = job((date(2026, 9, 30), 1.3702), stored={"2026-09-30"})
        assert result == (False, False)
        table.insert.assert_not_called()

    def test_one_failed_attempt_is_not_an_alarm(self, caplog):
        with caplog.at_level(logging.ERROR):
            result, _ = job(RuntimeError("down"), stored={"2026-09-30"})
        assert result == (False, False)
        assert "exchange_rate_stale" not in caplog.text

    def test_a_source_that_stopped_working_is_reported(self, caplog):
        """The bank's answer changed for good: the stored rate is what gets old."""
        with caplog.at_level(logging.ERROR):
            result, _ = job(RuntimeError("Valet response has no 'observations' list"), stored={"2026-09-24"})
        assert result == (False, True)
        assert "exchange_rate_stale" in caplog.text

    def test_a_source_that_stopped_publishing_is_reported(self, caplog):
        with caplog.at_level(logging.ERROR):
            result, _ = job((date(2026, 9, 24), 1.36), stored={"2026-09-24"})
        assert result == (False, True)
        assert "exchange_rate_stale" in caplog.text

    def test_an_old_rate_is_reported_even_when_it_was_only_stored_now(self, caplog):
        """After host downtime the newest rate can be new to us and still too old."""
        with caplog.at_level(logging.ERROR):
            result, table = job((date(2026, 9, 24), 1.36), stored={"2026-09-10"})
        table.insert.assert_called_once()
        assert result == main.RateResult(stored=True, stale=True)
        assert "exchange_rate_stale" in caplog.text

    def test_never_raises_when_the_database_is_down_too(self):
        with patch.object(main, "supabase") as sb, \
             patch.object(main, "fetch_latest_boc_usd_cad", side_effect=RuntimeError("down")):
            sb.table.side_effect = RuntimeError("no database")
            assert main.fetch_and_store_exchange_rate() == (False, False)
