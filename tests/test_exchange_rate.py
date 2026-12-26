#!/usr/bin/env python3
"""
Tests for the Bank of Canada exchange-rate job in main.py: the Valet JSON API,
one row per observation date (missed ones included), and a warning when the rate stops updating.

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
    def test_takes_every_usable_observation(self):
        session = valet_session({"observations": [
            {"d": "2026-09-28", "FXUSDCAD": {"v": "1.3610"}},
            {"d": "2026-09-30", "FXUSDCAD": {"v": "1.3702"}},
            {"d": "2026-09-29", "FXUSDCAD": {"v": "1.3650"}},
            {"d": "2026-10-01", "FXUSDCAD": {}},              # not published yet
            {"d": "2026-10-02", "FXUSDCAD": {"v": "13.70"}},  # outside the sanity band
        ]})
        assert main.fetch_boc_usd_cad(date(2026, 9, 28), session=session) == {
            date(2026, 9, 28): 1.3610, date(2026, 9, 29): 1.3650, date(2026, 9, 30): 1.3702}
        assert session.get.call_args.kwargs["params"] == {"start_date": "2026-09-28"}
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
            main.fetch_boc_usd_cad(date(2026, 9, 28), session=valet_session(payload))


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


def job(published, stored=(), today=date(2026, 10, 1)):
    """
    Run the job against a fake exchange_rates table holding `stored` dates and
    a bank that has `published` {date: rate}, or fails with that exception.
    """
    table = MagicMock()
    table.select.return_value.order.return_value.limit.return_value.execute.return_value.data = [
        {"recorded_at": f"{day}T00:00:00"} for day in sorted(stored, reverse=True)[:1]]
    clock = MagicMock(wraps=datetime)
    clock.now.return_value = datetime(today.year, today.month, today.day, 12, tzinfo=timezone.utc)

    def bank(since):
        if isinstance(published, Exception):
            raise published
        return {date.fromisoformat(day): rate for day, rate in published.items() if day >= since.isoformat()}

    with patch.object(main, "supabase") as sb, patch.object(main, "datetime", clock), \
         patch.object(main, "fetch_boc_usd_cad", side_effect=bank):
        sb.table.return_value = table
        sb.rpc.return_value.execute.return_value.data = [[day, 1.3] for day in sorted(stored)]
        return main.fetch_and_store_exchange_rate(), table


def rows(rates):
    return [{"usd_to_cad": rate, "recorded_at": f"{day}T00:00:00"} for day, rate in rates.items()]


class TestFetchAndStoreExchangeRate:
    def test_stores_a_new_date(self):
        result, table = job({"2026-09-29": 1.3650, "2026-09-30": 1.3702}, stored={"2026-09-29"})
        assert result == (True, False)
        table.insert.assert_called_once_with(rows({"2026-09-30": 1.3702}))

    def test_skips_a_date_already_stored(self):
        result, table = job({"2026-09-30": 1.3702}, stored={"2026-09-30"})
        assert result == (False, False)
        table.insert.assert_not_called()

    def test_stores_every_day_that_an_outage_missed(self):
        week = {"2027-01-11": 1.41, "2027-01-12": 1.42, "2027-01-13": 1.43, "2027-01-14": 1.44, "2027-01-15": 1.45}
        result, table = job({"2027-01-04": 1.40, **week}, stored={"2027-01-04"}, today=date(2027, 1, 16))
        assert result == (True, False)
        table.insert.assert_called_once_with(rows(week))

    def test_fills_a_gap_behind_the_newest_stored_rate(self):
        """What an older version left out: it stored only the newest rate after an outage."""
        result, table = job({"2026-09-28": 1.361, "2026-09-29": 1.365, "2026-09-30": 1.37},
                            stored={"2026-09-28", "2026-09-30"})
        assert result == (True, False)
        table.insert.assert_called_once_with(rows({"2026-09-29": 1.365}))

    def test_an_outage_of_more_than_a_year_leaves_no_gap(self):
        published = {"2025-06-02": 1.37, "2025-06-03": 1.38, "2026-09-30": 1.37}
        _, table = job(published, stored={"2025-06-02"})
        table.insert.assert_called_once_with(rows({"2025-06-03": 1.38, "2026-09-30": 1.37}))

    def test_starts_with_an_empty_table(self):
        result, table = job({"2026-09-30": 1.37})
        assert result == (True, False)
        table.insert.assert_called_once_with(rows({"2026-09-30": 1.37}))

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
            result, _ = job({"2026-09-24": 1.36}, stored={"2026-09-24"})
        assert result == (False, True)
        assert "exchange_rate_stale" in caplog.text

    def test_an_old_rate_is_reported_even_when_it_was_only_stored_now(self, caplog):
        """After host downtime the newest rate can be new to us and still too old."""
        with caplog.at_level(logging.ERROR):
            result, table = job({"2026-09-24": 1.36}, stored={"2026-09-10"})
        table.insert.assert_called_once()
        assert result == main.RateResult(stored=True, stale=True)
        assert "exchange_rate_stale" in caplog.text

    def test_never_raises_when_the_database_is_down_too(self):
        with patch.object(main, "supabase") as sb, \
             patch.object(main, "fetch_boc_usd_cad", side_effect=RuntimeError("down")):
            sb.table.side_effect = RuntimeError("no database")
            assert main.fetch_and_store_exchange_rate() == (False, False)
