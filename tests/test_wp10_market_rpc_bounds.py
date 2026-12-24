"""
Static guards for the WP10 database changes (review findings F142, F145, F148)
and the return-anchor age rule (01-PRODUCT-DIRECTION.md section 9 item 5).

Each check reads the EFFECTIVE definition of a function: the last CREATE
[OR REPLACE] FUNCTION for that name in apply order (the two out-of-band files
first, then the numbered files; README.md "The ordering constraints that
matter"). No database is needed.

Run with: python -m pytest tests/test_wp10_market_rpc_bounds.py -v
"""
import os
import re
from pathlib import Path

import pytest

MIGRATIONS = Path(os.environ.get("POKEFIN_MIGRATIONS_DIR",
                                 Path(__file__).resolve().parent.parent / "migrations"))
EARLY_FILES = ("create_box_recipes.sql", "20260506_market_performance_functions.sql")
LINE_COMMENT = re.compile(r"--[^\n]*")


def apply_order():
    files = sorted(p.name for p in MIGRATIONS.glob("*.sql"))
    early = [f for f in EARLY_FILES if f in files]
    return early + [f for f in files if f not in early]


def effective(fn):
    """(file, statement text without comments) of the last definition of fn."""
    head = re.compile(
        r"CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+public\." + fn + r"\s*\(", re.I)
    found = None
    for name in apply_order():
        sql = LINE_COMMENT.sub("", (MIGRATIONS / name).read_text())
        for m in head.finditer(sql):
            tag = re.compile(r"\bAS\s+(\$[A-Za-z_]*\$)", re.I).search(sql, m.end())
            assert tag, f"{name}: no dollar-quoted body for {fn}"
            end = sql.find(tag.group(1), tag.end())
            assert end != -1, f"{name}: unterminated body for {fn}"
            found = (name, sql[m.start():end + len(tag.group(1))])
    assert found, f"no definition of public.{fn} in {MIGRATIONS}"
    return found


def squash(text):
    return re.sub(r"\s+", " ", text).lower()


def test_metrics_history_cte_is_bounded():
    name, body = effective("get_market_product_metrics")
    assert "recorded_at >= current_date - 366" in squash(body), (
        f"{name}: daily_history must be bounded to the last 366 days (F142)")


def test_metrics_anchors_are_index_probes_not_cte_scans():
    name, body = effective("get_market_product_metrics")
    s = squash(body)
    assert s.count("left join lateral") == 6, f"{name}: expected six LATERAL anchors"
    assert "from daily_history dh where dh.product_id = ap.id" not in s, (
        f"{name}: correlated daily_history subqueries are back (F142)")
    for bound in ("< current_date ", "< current_date - 6 ", "< current_date - 29 ",
                  "< current_date - 89 ", "< current_date - 179 ",
                  "< current_date - 364 "):
        assert "h.recorded_at " + bound in s, f"{name}: anchor bound {bound!r} missing"


def test_metrics_return_anchors_have_a_maximum_age():
    # Return anchor tolerances (0028 header): 7 days for 7d and 30d, 14 days
    # for 90d, 180d and 365d, so the lower bound is current_date - (N + tol).
    # WP25 greps 0028 for these literals.
    name, body = effective("get_market_product_metrics")
    s = squash(body)
    for upper, lower in (("6", "14"), ("29", "37"), ("89", "104"),
                         ("179", "194"), ("364", "379")):
        probe = (f"h.recorded_at < current_date - {upper} "
                 f"and h.recorded_at >= current_date - {lower} ")
        assert probe in s, f"{name}: anchor-age bound {probe!r} missing"
    assert "h.recorded_at < current_date order by" in s, (
        f"{name}: the 1d anchor has no lower bound")


def test_volume_reads_are_index_probes_and_listings_is_unbounded():
    name, body = effective("get_market_product_volume_metrics")
    s = squash(body)
    day_freshness = s[s.index("day_freshness as ("):s.index("sales_agg as (")]
    assert "sh.bucket_date >= current_date - 63" in day_freshness, (
        f"{name}: day_freshness must be bounded to 63 days (F148)")
    assert "order by sh.bucket_date desc limit 1" in day_freshness, (
        f"{name}: day_freshness must be a per-product LIMIT 1 probe (F148)")
    # From the CTE to the first CASE of the final SELECT. (The final SELECT's
    # "ll.snapshot_date >= current_date - 3" gates must stay outside the slice.)
    start = s.index("latest_listings as (")
    latest_listings = s[start:s.index("case when df.newest_day_bucket", start)]
    assert "order by lh.snapshot_date desc limit 1" in latest_listings, (
        f"{name}: latest_listings must be a per-product LIMIT 1 probe (F148)")
    assert "distinct on" not in latest_listings, (
        f"{name}: DISTINCT ON walks every index entry; use the LATERAL probe (F148)")
    assert "current_date" not in latest_listings and "snapshot_date >" not in latest_listings, (
        f"{name}: latest_listings must stay unbounded; listings_snapshot_date is "
        "returned for stale products on purpose (0022, F148 verifier correction)")


def test_portfolio_history_is_security_invoker():
    name, stmt = effective("get_portfolio_history")
    s = squash(stmt)
    assert "security definer" not in s, (
        f"{name}: get_portfolio_history must be SECURITY INVOKER so RLS applies (F145)")
    assert "security invoker" in s


def test_portfolio_history_is_not_executable_by_anon():
    text = squash(LINE_COMMENT.sub("", "\n".join(
        (MIGRATIONS / n).read_text() for n in apply_order())))
    assert re.search(
        r"revoke execute on function public\.get_portfolio_history\(bigint, integer\) "
        r"from public, anon", text), "EXECUTE must be revoked from PUBLIC and anon"


@pytest.mark.parametrize("fn", ["get_market_product_metrics",
                                "get_market_product_volume_metrics",
                                "get_portfolio_history"])
def test_search_path_is_pinned_after_the_last_definition(fn):
    name, _ = effective(fn)
    sql = squash(LINE_COMMENT.sub("", (MIGRATIONS / name).read_text()))
    last_create = max(m.start() for m in re.finditer(
        r"create (?:or replace )?function public\." + fn + r"\(", sql))
    assert re.search(r"alter function public\." + fn + r"\([^)]*\) set search_path = public",
                     sql[last_create:]), (
        f"{name}: CREATE OR REPLACE resets proconfig; re-pin search_path after it")
