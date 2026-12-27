#!/usr/bin/env python3
"""
Comprehensive unit tests for the enhanced backfill_historical_prices.py

Tests cover:
- Multi-timeframe scraping (1M, 3M, 6M, 1Y)
- Checkpoint management (save, load, resume)
- Rate limiting with exponential backoff
- Session recycling
- Error handling and retries
- CLI argument parsing (--forward, --reverse, --resume, --debug)
- Date parsing and deduplication
- Supabase integration

Run with: python -m pytest tests/test_backfill_enhanced.py -v
"""
import argparse
import sys
import json
import tempfile
import os
from datetime import datetime, timedelta, timezone
from unittest.mock import MagicMock, patch, mock_open, call
import pytest

# Mock external dependencies
sys.modules['secretsFile'] = MagicMock()
sys.modules['secretsFile'].SUPABASE_URL = 'https://test.supabase.co'
sys.modules['secretsFile'].SUPABASE_KEY = 'test-key'


# === Checkpoint Manager Tests ===
class TestCheckpointManager:
    """Tests for CheckpointManager class"""

    @patch('builtins.open', new_callable=mock_open)
    @patch('os.path.exists', return_value=False)
    def test_checkpoint_manager_creates_new_checkpoint(self, mock_exists, mock_file):
        """Should create new checkpoint if file doesn't exist"""
        from backfill_historical_prices import CheckpointManager

        checkpoint = CheckpointManager("test_checkpoint.json")

        assert checkpoint.data['processed_products'] == []
        assert checkpoint.data['failed_products'] == []
        assert checkpoint.data['stats']['total_inserted'] == 0
        assert checkpoint.data['stats']['total_failed'] == 0
        assert checkpoint.data['stats']['total_skipped'] == 0

    @patch('builtins.open', new_callable=mock_open, read_data='{"processed_products": [1, 2], "failed_products": [3], "stats": {"total_inserted": 100, "total_failed": 1, "total_skipped": 5}, "last_updated": "2025-01-09T10:00:00"}')
    @patch('os.path.exists', return_value=True)
    def test_checkpoint_manager_loads_existing_checkpoint(self, mock_exists, mock_file):
        """Should load existing checkpoint from file"""
        from backfill_historical_prices import CheckpointManager

        checkpoint = CheckpointManager("test_checkpoint.json")

        assert 1 in checkpoint.data['processed_products']
        assert 2 in checkpoint.data['processed_products']
        assert 3 in checkpoint.data['failed_products']
        assert checkpoint.data['stats']['total_inserted'] == 100

    @patch('builtins.open', new_callable=mock_open)
    @patch('os.path.exists', return_value=False)
    def test_checkpoint_mark_processed(self, mock_exists, mock_file):
        """Should mark product as processed"""
        from backfill_historical_prices import CheckpointManager

        checkpoint = CheckpointManager("test_checkpoint.json")
        checkpoint.mark_processed(123)

        assert 123 in checkpoint.data['processed_products']

    @patch('builtins.open', new_callable=mock_open)
    @patch('os.path.exists', return_value=False)
    def test_checkpoint_mark_failed(self, mock_exists, mock_file):
        """Should mark product as failed"""
        from backfill_historical_prices import CheckpointManager

        checkpoint = CheckpointManager("test_checkpoint.json")
        checkpoint.mark_failed(456)

        assert 456 in checkpoint.data['failed_products']

    @patch('builtins.open', new_callable=mock_open)
    @patch('os.path.exists', return_value=False)
    def test_checkpoint_is_processed(self, mock_exists, mock_file):
        """Should check if product is processed"""
        from backfill_historical_prices import CheckpointManager

        checkpoint = CheckpointManager("test_checkpoint.json")
        checkpoint.mark_processed(789)

        assert checkpoint.is_processed(789) is True
        assert checkpoint.is_processed(999) is False

    @patch('builtins.open', new_callable=mock_open)
    @patch('os.path.exists', return_value=False)
    def test_checkpoint_update_stats(self, mock_exists, mock_file):
        """Should update statistics"""
        from backfill_historical_prices import CheckpointManager

        checkpoint = CheckpointManager("test_checkpoint.json")
        checkpoint.update_stats(inserted=50, failed=2, skipped=10)

        assert checkpoint.data['stats']['total_inserted'] == 50
        assert checkpoint.data['stats']['total_failed'] == 2
        assert checkpoint.data['stats']['total_skipped'] == 10


# === Rate Limiter Tests ===
class TestRateLimiter:
    """Tests for RateLimiter class"""

    def test_rate_limiter_initializes_correctly(self):
        """Should initialize with config values"""
        from backfill_historical_prices import RateLimiter, RATE_LIMIT_CONFIG

        limiter = RateLimiter()

        assert limiter.config == RATE_LIMIT_CONFIG
        assert limiter.last_request_time == 0
        assert limiter.consecutive_errors == 0

    @patch('time.sleep')
    @patch('time.time', side_effect=[0, 1])  # First call returns 0, second returns 1
    def test_rate_limiter_waits_minimum_delay(self, mock_time, mock_sleep):
        """Should wait at least min_delay seconds"""
        from backfill_historical_prices import RateLimiter

        limiter = RateLimiter()
        limiter.wait()

        # Should have called sleep with some positive value
        assert mock_sleep.called

    def test_rate_limiter_records_errors(self):
        """Should increment consecutive_errors counter"""
        from backfill_historical_prices import RateLimiter

        limiter = RateLimiter()
        limiter.record_error()
        limiter.record_error()

        assert limiter.consecutive_errors == 2

    def test_rate_limiter_resets_errors(self):
        """Should reset consecutive_errors to 0"""
        from backfill_historical_prices import RateLimiter

        limiter = RateLimiter()
        limiter.record_error()
        limiter.record_error()
        limiter.reset_errors()

        assert limiter.consecutive_errors == 0


# === Multi-Timeframe Extraction Tests ===
class TestMultiTimeframeExtraction:
    """Tests for multi-timeframe historical data extraction"""

    def test_api_range_labels(self):
        """Should pull the same four timeframes the old Selenium buttons did.

        Retargeted from TIMEFRAME_BUTTONS when the backfill moved from
        clicking chart buttons to the infinite-api ranges.
        """
        from backfill_historical_prices import API_RANGE_CONFIG

        labels = [r["label"] for r in API_RANGE_CONFIG]
        assert labels == ['1M', '3M', '6M', '1Y']

    def test_api_ranges_are_ordered_finest_first(self):
        """Dedupe is first-wins, so the finest granularity must come first or
        weekly prices would overwrite real daily ones."""
        from backfill_historical_prices import API_RANGE_CONFIG

        assert API_RANGE_CONFIG[0]["keys"][0] == "month"
        assert API_RANGE_CONFIG[-1]["keys"][0] == "annual"

    def test_is_date_range_detection(self):
        """Should correctly identify which timeframes use date ranges"""
        timeframes_with_ranges = ['6M', '1Y']
        timeframes_without_ranges = ['1M', '3M']

        for tf in timeframes_with_ranges:
            is_range = tf in ['6M', '1Y']
            assert is_range is True

        for tf in timeframes_without_ranges:
            is_range = tf in ['6M', '1Y']
            assert is_range is False

    def test_deduplication_prefers_shorter_timeframes(self):
        """Should prefer data from shorter timeframes (more granular)"""
        # Simulate data from multiple timeframes
        all_historical_data = [
            {'date': '2025-01-01', 'price': 100.0},  # From 1Y (weekly)
            {'date': '2025-01-02', 'price': 102.0},  # From 6M (weekly)
            {'date': '2025-01-01', 'price': 105.0},  # From 1M (daily) - should win
        ]

        # Simulate deduplication logic (reversed to prefer earlier = shorter timeframe)
        deduplicated = {}
        for entry in reversed(all_historical_data):
            date = entry['date']
            if date not in deduplicated:
                deduplicated[date] = entry

        final_data = list(deduplicated.values())

        # Find entry for 2025-01-01
        entry_0101 = next(e for e in final_data if e['date'] == '2025-01-01')
        # Should prefer the last occurrence in reversed list = first in original = 1Y data
        # But wait, we want shortest timeframe which comes LAST in the list
        # So we reverse, then take first occurrence = shortest timeframe wins
        assert entry_0101['price'] == 105.0  # From 1M (shortest/most granular)


# === Date Parsing Tests ===
class TestToDate:
    """Tests for _to_date.

    Replaces TestParseShortDate: parse_short_date existed to recover a year
    from an "M/D" string scraped out of the chart tooltip. The infinite-api
    returns unambiguous ISO dates, so that heuristic — and its 7-day future
    tolerance — no longer has anything to parse.
    """

    def test_parses_iso_date(self):
        from backfill_historical_prices import _to_date

        result = _to_date("2026-07-04")

        assert (result.year, result.month, result.day) == (2026, 7, 4)

    def test_rejects_malformed_dates(self):
        from backfill_historical_prices import _to_date

        assert _to_date("07/04/2026") is None
        assert _to_date("not-a-date") is None
        assert _to_date("") is None


# === CLI Argument Tests ===
class TestCLIArguments:
    """Tests for CLI argument parsing"""

    def test_forward_flag(self):
        """Should parse --forward flag"""
        parser = argparse.ArgumentParser()
        parser.add_argument("--forward", action="store_true")
        parser.add_argument("--reverse", action="store_true")
        parser.add_argument("--resume", type=str, default=None)
        parser.add_argument("--debug", action="store_true")

        args = parser.parse_args(["--forward"])

        assert args.forward is True
        assert args.reverse is False

    def test_reverse_flag(self):
        """Should parse --reverse flag"""
        parser = argparse.ArgumentParser()
        parser.add_argument("--forward", action="store_true")
        parser.add_argument("--reverse", action="store_true")
        parser.add_argument("--resume", type=str, default=None)
        parser.add_argument("--debug", action="store_true")

        args = parser.parse_args(["--reverse"])

        assert args.reverse is True
        assert args.forward is False

    def test_resume_flag_with_filename(self):
        """Should parse --resume flag with checkpoint filename"""
        parser = argparse.ArgumentParser()
        parser.add_argument("--forward", action="store_true")
        parser.add_argument("--reverse", action="store_true")
        parser.add_argument("--resume", type=str, default=None)
        parser.add_argument("--debug", action="store_true")

        args = parser.parse_args(["--resume", "checkpoint_20250109.json"])

        assert args.resume == "checkpoint_20250109.json"

    def test_debug_flag(self):
        """Should parse --debug flag"""
        parser = argparse.ArgumentParser()
        parser.add_argument("--forward", action="store_true")
        parser.add_argument("--reverse", action="store_true")
        parser.add_argument("--resume", type=str, default=None)
        parser.add_argument("--debug", action="store_true")

        args = parser.parse_args(["--debug"])

        assert args.debug is True

    def test_no_flags_defaults(self):
        """Should have correct defaults when no flags provided"""
        parser = argparse.ArgumentParser()
        parser.add_argument("--forward", action="store_true")
        parser.add_argument("--reverse", action="store_true")
        parser.add_argument("--resume", type=str, default=None)
        parser.add_argument("--debug", action="store_true")

        args = parser.parse_args([])

        assert args.forward is False
        assert args.reverse is False
        assert args.resume is None
        assert args.debug is False


# === Date Range and Expansion Tests ===
class TestDateRangeExpansion:
    """Tests for date range expansion logic"""

    def test_expand_3_day_range(self):
        """Should expand 3-day range into individual days"""
        start_date = datetime(2025, 1, 5)
        end_date = datetime(2025, 1, 7)
        price = 100.0

        historical_data = []
        current_date = start_date
        while current_date <= end_date:
            historical_data.append({
                'date': current_date.strftime("%Y-%m-%d"),
                'price': price
            })
            current_date += timedelta(days=1)

        assert len(historical_data) == 3
        assert historical_data[0]['date'] == '2025-01-05'
        assert historical_data[1]['date'] == '2025-01-06'
        assert historical_data[2]['date'] == '2025-01-07'

    def test_expand_week_range(self):
        """Should expand weekly range into 7 days"""
        start_date = datetime(2025, 1, 1)
        end_date = datetime(2025, 1, 7)
        price = 105.0

        historical_data = []
        current_date = start_date
        while current_date <= end_date:
            historical_data.append({
                'date': current_date.strftime("%Y-%m-%d"),
                'price': price
            })
            current_date += timedelta(days=1)

        assert len(historical_data) == 7


# === Session Recycling Tests ===
class TestSessionRecycling:
    """Tests for browser session recycling logic"""

    def test_session_recycle_after_threshold(self):
        """Should recycle session after RATE_LIMIT_CONFIG['session_recycle_after'] products"""
        from backfill_historical_prices import RATE_LIMIT_CONFIG

        session_product_count = 0
        should_recycle = False

        for _ in range(RATE_LIMIT_CONFIG['session_recycle_after'] + 1):
            session_product_count += 1
            if session_product_count >= RATE_LIMIT_CONFIG['session_recycle_after']:
                should_recycle = True
                break

        assert should_recycle is True

    def test_browser_profile_rotation(self):
        """Should have multiple browser fingerprints available.

        Retargeted from USER_AGENTS, which became BROWSER_PROFILES when the
        rewrite started rotating full fingerprints rather than bare UA strings.
        """
        from backfill_historical_prices import BROWSER_PROFILES

        assert len(BROWSER_PROFILES) >= 2
        assert all('Mozilla/5.0' in p["User-Agent"] for p in BROWSER_PROFILES)


# === Data Filtering Tests ===
class TestDataFiltering:
    """Tests for filtering historical data"""

    def test_filter_by_date_range(self):
        """Should filter data to target date range"""
        historical_data = [
            {'date': '2024-12-01', 'price': 100},
            {'date': '2025-01-01', 'price': 105},
            {'date': '2025-01-15', 'price': 110},
            {'date': '2025-02-01', 'price': 115},
        ]
        product_start_date = "2025-01-01"
        target_end_date = "2025-01-31"

        filtered_data = [
            entry for entry in historical_data
            if product_start_date <= entry['date'] <= target_end_date
        ]

        assert len(filtered_data) == 2
        assert filtered_data[0]['date'] == '2025-01-01'
        assert filtered_data[1]['date'] == '2025-01-15'

    def test_filter_out_existing_dates(self):
        """Should exclude dates that already exist in database"""
        filtered_data = [
            {'date': '2025-01-01', 'price': 100},
            {'date': '2025-01-02', 'price': 105},
            {'date': '2025-01-03', 'price': 110},
        ]
        existing_dates = {'2025-01-01', '2025-01-03'}

        new_entries = [entry for entry in filtered_data if entry['date'] not in existing_dates]

        assert len(new_entries) == 1
        assert new_entries[0]['date'] == '2025-01-02'


# === Release Date Handling Tests ===
class TestReleaseDateHandling:
    """Tests for product release date handling"""

    def test_use_release_date_when_after_target_start(self):
        """Should use release date if it's after target start"""
        target_start_date = "2024-10-01"
        release_date_str = "2024-11-15"

        release_date = datetime.strptime(release_date_str, "%Y-%m-%d").date()
        target_start = datetime.strptime(target_start_date, "%Y-%m-%d").date()

        if release_date > target_start:
            product_start_date = release_date.strftime("%Y-%m-%d")
        else:
            product_start_date = target_start_date

        assert product_start_date == "2024-11-15"

    def test_use_target_start_when_release_before(self):
        """Should use target start if release date is before it"""
        target_start_date = "2024-10-01"
        release_date_str = "2024-08-15"

        release_date = datetime.strptime(release_date_str, "%Y-%m-%d").date()
        target_start = datetime.strptime(target_start_date, "%Y-%m-%d").date()

        if release_date > target_start:
            product_start_date = release_date.strftime("%Y-%m-%d")
        else:
            product_start_date = target_start_date

        assert product_start_date == "2024-10-01"

    def test_parse_iso_release_date(self):
        """Should parse ISO format release date"""
        release_date_str = "2024-11-15T00:00:00Z"

        if 'T' in release_date_str:
            release_date = datetime.fromisoformat(release_date_str.replace('Z', '+00:00')).date()
        else:
            release_date = datetime.strptime(release_date_str.split(' ')[0], "%Y-%m-%d").date()

        assert release_date == datetime(2024, 11, 15).date()


# === Days Validation Tests ===
class TestDaysValidation:
    """Tests for days parameter validation"""

    def test_days_exceeding_365_adjusted(self):
        """Should adjust days to 365 if exceeding maximum"""
        days = 1000

        if days > 365:
            days = 365

        assert days == 365

    def test_days_within_limit_unchanged(self):
        """Should keep days unchanged if within limit"""
        days = 180

        if days > 365:
            days = 365

        assert days == 180


# === Batch Insert Tests ===
class TestBatchInsert:
    """Tests for batch insert logic"""

    def test_batch_entries_format(self):
        """Should format entries correctly for batch insert"""
        new_entries = [
            {'date': '2025-01-01', 'price': 100.0},
            {'date': '2025-01-02', 'price': 105.0},
        ]
        product_id = 123

        batch_entries = [
            {
                "product_id": product_id,
                "usd_price": entry['price'],
                "recorded_at": f"{entry['date']} 12:00:00"
            }
            for entry in new_entries
        ]

        assert len(batch_entries) == 2
        assert batch_entries[0]['product_id'] == 123
        assert batch_entries[0]['usd_price'] == 100.0
        assert batch_entries[0]['recorded_at'] == "2025-01-01 12:00:00"


# === Integration Tests ===
class TestIntegration:
    """Integration-style tests for complete scenarios"""

    def test_forward_reverse_split_covers_all(self):
        """Forward and reverse should cover all products without overlap"""
        total_count = 1000
        midpoint = total_count // 2

        forward_indices = set(range(0, midpoint))
        reverse_indices = set(range(midpoint, total_count))

        # No overlap
        assert len(forward_indices & reverse_indices) == 0
        # Complete coverage
        assert len(forward_indices | reverse_indices) == total_count

    def test_finer_granularity_wins_when_ranges_overlap(self):
        """The real multi-range property: ranges are merged first-wins in
        API_RANGE_CONFIG order, so a real daily price from `month` must beat
        the flat-filled value the weekly `annual` bucket expands to for the
        same date.

        Replaces test_multi_timeframe_comprehensive_coverage, which built
        throwaway dicts and asserted len(...) > 50 on a list it had just
        constructed with exactly 50 entries — it never imported the module.
        """
        from backfill_historical_prices import expand_buckets_to_daily

        # A weekly bucket flat-fills 7 days at one price...
        weekly = expand_buckets_to_daily([
            {"bucketStartDate": "2026-06-01", "marketPrice": "100.00"},
            {"bucketStartDate": "2026-06-08", "marketPrice": "110.00"},
        ])
        weekly_by_date = {e["date"]: e["price"] for e in weekly}
        assert weekly_by_date["2026-06-01"] == 100.0
        assert weekly_by_date["2026-06-07"] == 100.0, "week should flat-fill"

        # ...while daily buckets carry the true per-day price.
        daily = expand_buckets_to_daily([
            {"bucketStartDate": "2026-06-05", "marketPrice": "103.50"},
            {"bucketStartDate": "2026-06-06", "marketPrice": "104.25"},
        ])
        daily_by_date = {e["date"]: e["price"] for e in daily}
        assert daily_by_date["2026-06-05"] == 103.5

        # Merged first-wins with the finer range first (as API_RANGE_CONFIG
        # orders them), the daily price must survive for the shared date.
        merged = {}
        for entry in daily + weekly:
            merged.setdefault(entry["date"], entry["price"])
        assert merged["2026-06-05"] == 103.5, "daily must beat flat-filled weekly"
        assert merged["2026-06-02"] == 100.0, "weekly still fills what daily lacks"

    def test_expand_skips_non_positive_and_malformed_prices(self):
        from backfill_historical_prices import expand_buckets_to_daily

        out = expand_buckets_to_daily([
            {"bucketStartDate": "2026-06-01", "marketPrice": "0"},
            {"bucketStartDate": "2026-06-02", "marketPrice": "n/a"},
            {"bucketStartDate": "2026-06-03", "marketPrice": "1,234.50"},
        ])

        by_date = {e["date"]: e["price"] for e in out}
        assert "2026-06-01" not in by_date
        assert "2026-06-02" not in by_date
        assert by_date["2026-06-03"] == 1234.50


class TestRangesCovering:
    """Tests for ranges_covering: each API range is one request against a
    bot-sensitive endpoint, and the ranges nest, so patching a recent hole
    should not pull the annual range as well."""

    def test_recent_gap_needs_only_the_month_range(self):
        from backfill_historical_prices import ranges_covering
        from datetime import date

        picked = ranges_covering(date(2026, 8, 1), today=date(2026, 8, 5))

        assert [r["label"] for r in picked] == ["1M"]

    def test_older_gap_widens_to_the_range_that_reaches_it(self):
        from backfill_historical_prices import ranges_covering
        from datetime import date

        assert [r["label"] for r in ranges_covering(date(2026, 6, 20), today=date(2026, 8, 5))] == ["1M", "3M"]
        assert [r["label"] for r in ranges_covering(date(2026, 4, 1), today=date(2026, 8, 5))] == ["1M", "3M", "6M"]

    def test_unknown_or_ancient_gap_falls_back_to_all_ranges(self):
        from backfill_historical_prices import ranges_covering, API_RANGE_CONFIG
        from datetime import date

        assert ranges_covering(None) == API_RANGE_CONFIG
        assert ranges_covering(date(2020, 1, 1), today=date(2026, 8, 5)) == API_RANGE_CONFIG

    def test_prefix_order_is_preserved(self):
        """The merge is first-wins, so a narrowed list must still start with
        the finest range or weekly prices would win over daily ones."""
        from backfill_historical_prices import ranges_covering, API_RANGE_CONFIG
        from datetime import date

        picked = ranges_covering(date(2026, 5, 1), today=date(2026, 8, 5))
        assert picked == API_RANGE_CONFIG[: len(picked)]


# === Error Handling Tests ===
class TestErrorHandling:
    """Tests for error handling scenarios"""

    def test_empty_products_list(self):
        """Should handle empty products list"""
        products = []
        processed_count = 0

        for product in products:
            processed_count += 1

        assert processed_count == 0

    def test_missing_sets_data(self):
        """Should handle product with missing sets data"""
        product = {
            "id": 1,
            "url": "https://example.com/product/1",
            "sets": None
        }

        sets_data = product.get("sets")
        release_date_str = None
        if sets_data and isinstance(sets_data, dict):
            release_date_str = sets_data.get("release_date")

        assert release_date_str is None

    def test_retry_logic_exhaustion(self):
        """Should stop retrying after max_retries"""
        from backfill_historical_prices import RATE_LIMIT_CONFIG

        max_retries = RATE_LIMIT_CONFIG['max_retries']
        attempts = 0

        for attempt in range(1, max_retries + 1):
            attempts += 1

        assert attempts == max_retries


# === Empty API answers vs failed requests ===
def _price_payload(buckets):
    return {"count": 1, "result": [{"variant": "Normal", "language": "English", "buckets": buckets}]}


def _price_bucket(date_str, price="10.00"):
    return {"bucketStartDate": date_str, "marketPrice": price}


EMPTY_ANSWER = ({"count": 0, "result": []}, None)
BLOCKED = (None, "HTTP 403")


class TestExpandBuckets:
    def test_a_price_is_not_carried_across_months_without_data(self):
        from backfill_historical_prices import MAX_CARRY_DAYS, expand_buckets_to_daily

        days = [e["date"] for e in expand_buckets_to_daily(
            [_price_bucket("2026-03-23"), _price_bucket("2026-09-01")])]
        assert days[0] == "2026-03-23"
        assert days[-2:] == ["2026-04-05", "2026-09-01"]
        assert len(days) == MAX_CARRY_DAYS + 1


class TestExtractHistoricalPricesApi:
    """A 200 with an empty result is an answer; only a failed request is not."""

    def _extract(self, response_for):
        import backfill_historical_prices as bhp

        with patch.object(bhp, '_request_price_history',
                          side_effect=lambda session, product_id, range_key, **kw: response_for(range_key)) as request:
            entries, ok = bhp.extract_historical_prices_api("95284", session=MagicMock())
        return entries, ok, request

    def test_empty_result_on_every_range_is_complete_with_no_prices(self):
        entries, ok, request = self._extract(lambda key: EMPTY_ANSWER)

        assert entries == []
        assert ok is True
        # One request per range: an empty answer must not fall through to
        # the alternate range keys.
        assert request.call_count == 4

    def test_failed_request_marks_incomplete(self):
        entries, ok, _ = self._extract(lambda key: BLOCKED)

        assert entries == []
        assert ok is False

    def test_empty_month_does_not_hide_prices_from_longer_ranges(self):
        """No sales in the last 30 days, but the quarter range has prices."""
        def response_for(key):
            if key == "quarter":
                return _price_payload([_price_bucket("2026-10-01"), _price_bucket("2026-10-04")]), None
            return EMPTY_ANSWER

        entries, ok, _ = self._extract(response_for)

        assert ok is True
        assert [e["date"] for e in entries] == ["2026-10-01", "2026-10-02", "2026-10-03", "2026-10-04"]


class TestCheckpointRecovery:
    def test_a_product_that_worked_on_resume_is_no_longer_failed(self, tmp_path):
        from backfill_historical_prices import CheckpointManager

        checkpoint = CheckpointManager(str(tmp_path / "c.json"))
        checkpoint.mark_failed(3)
        checkpoint.mark_processed(3)
        assert checkpoint.data['failed_products'] == []

    def test_a_day_that_already_has_a_price_is_not_a_failure(self):
        import backfill_historical_prices as bhp

        with patch.object(bhp, 'supabase') as sb:
            sb.table.return_value.insert.return_value.execute.side_effect = Exception(
                "{'code': '23505', 'message': 'duplicate key value'}")
            assert bhp.batch_insert_price_history([{"product_id": 1}]) == (0, 0)

    def test_a_database_that_is_away_is_not_asked_row_by_row(self):
        import httpx

        import backfill_historical_prices as bhp
        import backfill_sales_volume as bsv

        away = httpx.ReadTimeout("timed out")
        for module, write, op in ((bhp, bhp.batch_insert_price_history, "insert"),
                                  (bsv, bsv.batch_upsert_sales_history, "upsert")):
            rows = [{"product_id": 1, "bucket_date": str(i)} for i in range(250)]
            with patch.object(module, 'supabase') as sb, patch('time.sleep'):
                execute = getattr(sb.table.return_value, op).return_value.execute
                execute.side_effect = [MagicMock(), away, away]
                assert write(rows) == (100, 150)
                execute.side_effect = [away, MagicMock(), MagicMock(), MagicMock()]  # a short outage costs nothing
                assert write(rows) == (250, 0)


class TestRateLimiterBackoffCap:
    def test_backoff_is_capped(self):
        from backfill_historical_prices import RateLimiter, RATE_LIMIT_CONFIG

        limiter = RateLimiter()
        assert limiter.backoff_seconds() == 0

        limiter.record_error()
        assert limiter.backoff_seconds() == 2

        for _ in range(20):
            limiter.record_error()
        assert limiter.backoff_seconds() == RATE_LIMIT_CONFIG['max_backoff']

    def test_wait_uses_the_capped_backoff(self):
        from backfill_historical_prices import RateLimiter, RATE_LIMIT_CONFIG

        limiter = RateLimiter()
        limiter.consecutive_errors = 20
        limiter.last_request_time = 1000.0
        with patch('time.time', return_value=1000.0), patch('time.sleep') as sleep:
            limiter.wait()

        waited = sleep.call_args[0][0]
        assert RATE_LIMIT_CONFIG['max_backoff'] < waited <= RATE_LIMIT_CONFIG['max_delay'] + RATE_LIMIT_CONFIG['max_backoff']


class TestBackfillPricesLoop:
    """backfill_prices end to end with Supabase, TCGPlayer and sleeps mocked."""

    def _run(self, products, response_for, insert_result=None, newest=None, **kwargs):
        import backfill_historical_prices as bhp

        checkpoint = MagicMock()
        done = set()
        checkpoint.mark_processed.side_effect = done.add
        checkpoint.is_processed.side_effect = done.__contains__
        checkpoint.checkpoint_file = "checkpoint_test.json"
        checkpoint.data = {'stats': {'total_inserted': 0, 'total_failed': 0, 'total_skipped': 0}}
        limiter = bhp.RateLimiter()

        with patch.object(bhp, 'CheckpointManager', return_value=checkpoint), \
             patch.object(bhp, 'RateLimiter', return_value=limiter), \
             patch.object(bhp, 'fetch_products_paginated', return_value=products), \
             patch.object(bhp, 'fetch_existing_price_dates',
                          return_value={newest} if isinstance(newest, str) else set()), \
             patch.object(bhp, 'fetch_newest_price_date',
                          **({'side_effect': newest} if isinstance(newest, Exception) else {'return_value': newest})), \
             patch.object(bhp, 'batch_insert_price_history',
                          side_effect=lambda entries: insert_result or (len(entries), 0)) as insert, \
             patch.object(bhp, '_create_session', return_value=MagicMock()), \
             patch.object(bhp, '_request_price_history',
                          side_effect=lambda session, product_id, range_key, **kw: response_for(product_id)) as request, \
             patch('time.sleep'):
            self.finished = bhp.backfill_prices(**kwargs)

        return checkpoint, limiter, insert, request

    @staticmethod
    def _product(db_id, tcg_id):
        return {"id": db_id, "url": f"https://www.tcgplayer.com/product/{tcg_id}", "variant": None, "sets": None}

    def test_product_without_price_history_is_skipped_not_retried(self):
        checkpoint, limiter, insert, request = self._run(
            [self._product(229, 95284)], lambda tcg_id: EMPTY_ANSWER)

        checkpoint.mark_processed.assert_called_once_with(229)
        checkpoint.mark_failed.assert_not_called()
        insert.assert_not_called()
        assert request.call_count == 4  # one pass over the four ranges, no retries
        assert limiter.consecutive_errors == 0

    def test_empty_products_do_not_slow_down_the_ones_after_them(self):
        """The stall: dead products grew the backoff for every later product."""
        yesterday = (datetime.now(timezone.utc).date() - timedelta(days=1)).strftime("%Y-%m-%d")

        def response_for(tcg_id):
            if tcg_id == "704191":
                return _price_payload([_price_bucket(yesterday)]), None
            return EMPTY_ANSWER

        products = [self._product(i, 90000 + i) for i in range(1, 6)] + [self._product(503, 704191)]
        checkpoint, limiter, insert, _ = self._run(products, response_for)

        assert limiter.consecutive_errors == 0
        insert.assert_called_once()
        assert insert.call_args[0][0][0]["product_id"] == 503
        checkpoint.mark_failed.assert_not_called()

    def test_a_stopped_run_does_not_call_itself_complete(self, caplog):
        with caplog.at_level("INFO"):
            self._run([self._product(i, 90000 + i) for i in range(1, 21)], lambda tcg_id: BLOCKED)
        assert self.finished is False
        assert "stopped early: 15 of 20 products not visited" in caplog.text
        assert "Backfill Complete" not in caplog.text

        self._run([self._product(229, 95284)], lambda tcg_id: EMPTY_ANSWER)
        assert self.finished is True

    def test_a_few_blocked_products_are_not_a_complete_run(self, caplog):
        """--products with fewer ids than the stop limit used to end with exit code 0."""
        with caplog.at_level("INFO"):
            self._run([self._product(i, 90000 + i) for i in (20, 21, 22)], lambda tcg_id: BLOCKED,
                      product_ids=[20, 21, 22])
        assert self.finished is False
        assert "3 product(s) failed: 20, 21, 22" in caplog.text
        assert "backfill_historical_prices.py --products 20,21,22 --resume checkpoint_test.json" in caplog.text
        assert "Backfill Complete" not in caplog.text

    @pytest.mark.parametrize("scope, flags", [
        ({"product_ids": [20, 21]}, "--products 20,21 --gaps-only"), ({}, "--gaps-only"),
        ({"start_idx": 0, "end_idx": 2}, "--forward --gaps-only"),
        ({"start_idx": 0, "end_idx": 2, "reverse": True}, "--reverse --gaps-only"),
    ])
    def test_the_resume_command_of_a_gaps_only_run_keeps_the_flag(self, scope, flags, caplog):
        """Without it the resumed run asks for all four ranges of every product that is left."""
        self._run([self._product(i, 90000 + i) for i in (20, 21)], lambda tcg_id: BLOCKED, gaps_only=True, **scope)
        assert f"backfill_historical_prices.py {flags} --resume checkpoint_test.json" in caplog.text

    def test_an_unknown_product_id_is_not_a_complete_run(self, caplog):
        self._run([self._product(20, 90020)], lambda tcg_id: EMPTY_ANSWER, product_ids=[20, 999])
        assert self.finished is False
        assert "not found in products table: [999]" in caplog.text

    def test_an_interrupted_run_is_not_a_complete_run(self, caplog):
        def response_for(tcg_id):
            if tcg_id == "90002":
                raise KeyboardInterrupt
            return EMPTY_ANSWER

        with caplog.at_level("INFO"):
            self._run([self._product(i, 90000 + i) for i in (1, 2, 3)], response_for)
        assert self.finished is False
        assert "2 of 3 products not visited" in caplog.text
        assert "Backfill Complete" not in caplog.text and "product(s) failed" not in caplog.text

    def test_blocked_requests_are_retried_then_the_run_stops(self):
        import backfill_historical_prices as bhp

        products = [self._product(i, 90000 + i) for i in range(1, 21)]
        checkpoint, limiter, insert, _ = self._run(products, lambda tcg_id: BLOCKED)

        limit = bhp.RATE_LIMIT_CONFIG['max_consecutive_failures']
        assert checkpoint.mark_failed.call_count == limit
        checkpoint.mark_processed.assert_not_called()
        insert.assert_not_called()
        assert limiter.backoff_seconds() == bhp.RATE_LIMIT_CONFIG['max_backoff']

    def test_a_refused_month_is_not_filled_with_weekly_prices(self):
        """Weekly values copied onto recent days used to stay for good,
        because later runs only fill days that are still empty."""
        today = datetime.now(timezone.utc).date()
        weekly = _price_payload([
            _price_bucket((today - timedelta(days=age)).strftime("%Y-%m-%d")) for age in range(3, 60, 7)])
        import backfill_historical_prices as bhp
        month_keys = bhp.API_RANGE_CONFIG[0]["keys"]

        with patch.object(bhp, '_request_price_history',
                          side_effect=lambda session, product_id, range_key, **kw:
                          BLOCKED if range_key in month_keys else (weekly, None)):
            entries, ok = bhp.extract_historical_prices_api("95284", session=MagicMock())

        assert ok is False
        assert entries, "days older than the refused range are still worth storing"
        assert max(e["date"] for e in entries) < (today - timedelta(days=30)).strftime("%Y-%m-%d")

    def test_a_partial_answer_is_retried_and_marked_failed(self):
        import backfill_historical_prices as bhp

        yesterday = (datetime.now(timezone.utc).date() - timedelta(days=1)).strftime("%Y-%m-%d")
        with patch.object(bhp, 'extract_historical_prices_api',
                          return_value=([{"date": yesterday, "price": 5.0}], False)) as extract:
            checkpoint, _, insert, _ = self._run([self._product(3, 90003)], lambda tcg_id: EMPTY_ANSWER)

        assert extract.call_count == bhp.RATE_LIMIT_CONFIG['max_retries']
        insert.assert_called_once()
        checkpoint.mark_failed.assert_called_once_with(3)
        checkpoint.mark_processed.assert_not_called()

    def test_a_failed_insert_is_retried_on_resume(self):
        yesterday = (datetime.now(timezone.utc).date() - timedelta(days=1)).strftime("%Y-%m-%d")
        checkpoint, _, _, _ = self._run(
            [self._product(3, 90003)],
            lambda tcg_id: (_price_payload([_price_bucket(yesterday)]), None),
            insert_result=(0, 1))
        checkpoint.mark_failed.assert_called_once_with(3)
        checkpoint.mark_processed.assert_not_called()

    @staticmethod
    def _day(age):
        return (datetime.now(timezone.utc).date() - timedelta(days=age)).strftime("%Y-%m-%d")

    def _daily_answer(self, tcg_id):
        return _price_payload([_price_bucket(self._day(age)) for age in range(6, -1, -1)]), None

    @pytest.mark.parametrize("newest_age, filled, left_out", [(4, [6, 5], 3), (0, [6, 5, 4, 3, 2, 1], 0)])
    def test_no_day_after_the_newest_stored_price_is_filled(self, newest_age, filled, left_out, caplog):
        """
        The site shows a price while the newest history row agrees with it.
        After an outage the backfill wrote newer rows and took the price of
        every product off the site until the next scraper run.
        """
        with caplog.at_level("INFO"):
            _, _, insert, _ = self._run([self._product(3, 90003)], self._daily_answer,
                                        newest=self._day(newest_age), gaps_only=True)
        days = [e["recorded_at"][:10] for call in insert.call_args_list for e in call[0][0]]
        assert days == [self._day(age) for age in filled]
        assert self.finished is True
        if left_out:
            assert f"Left out {left_out} day(s) after the newest stored price of 1 product(s)" in caplog.text
            assert "Run ./run_scraper.sh, then: python backfill_historical_prices.py --gaps-only" in caplog.text
            assert "Backfill Complete!" not in caplog.text
        else:
            assert "Left out" not in caplog.text and "Backfill Complete!" in caplog.text

    def test_a_product_without_any_price_is_filled_up_to_yesterday(self):
        _, _, insert, _ = self._run([self._product(3, 90003)], self._daily_answer, newest=None)
        assert insert.call_args[0][0][-1]["recorded_at"][:10] == self._day(1)

    @pytest.mark.parametrize("kwargs", [{"newest": RuntimeError("timed out")}, {"insert_result": (0, 6)}])
    def test_a_database_that_fails_stops_the_run(self, kwargs, caplog):
        """It used to ask TCGplayer for all 300 products and wait for the database 300 times."""
        _, _, insert, _ = self._run([self._product(i, 90000 + i) for i in range(1, 21)], self._daily_answer, **kwargs)
        assert self.finished is False
        assert "stopped early: 15 of 20 products not visited" in caplog.text
        if "newest" in kwargs:
            insert.assert_not_called()  # nothing is written without knowing what is stored

    def test_product_ids_limit_the_run(self):
        yesterday = (datetime.now(timezone.utc).date() - timedelta(days=1)).strftime("%Y-%m-%d")
        products = [self._product(i, 90000 + i) for i in (501, 502, 503, 504)]

        checkpoint, _, insert, request = self._run(
            products, lambda tcg_id: (_price_payload([_price_bucket(yesterday)]), None),
            product_ids=[503, 504, 999])

        assert {c.kwargs["product_id"] for c in request.call_args_list} == {"90503", "90504"}
        assert [c[0][0] for c in checkpoint.mark_processed.call_args_list] == [503, 504]
        assert insert.call_count == 2


if __name__ == "__main__":
    pytest.main([__file__, "-v"])
