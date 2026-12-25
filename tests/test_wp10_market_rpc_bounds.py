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


def test_metrics_reads_are_bounded_per_product_and_unsorted():
    name, body = effective("get_market_product_metrics")
    s = squash(body)
    # The 1-year pass starts at return_365d's anchor (0054), one index probe.
    anchor = ("coalesce(( select a.recorded_at from public.product_price_history a "
              "where a.product_id = r.product_id and a.recorded_at < current_date - 364 "
              "and a.recorded_at >= current_date - 379 "
              "order by a.recorded_at desc limit 1 ), current_date - 364)")
    for start in ("current_date - 90", anchor):
        assert (f"where h.product_id = r.product_id and h.recorded_at >= "
                f"{start} window w as (order by h.recorded_at") in s, (
            f"{name}: each pass must read one product in index order (F142)")
    assert s.count("from public.product_price_history h") == 2, (
        f"{name}: only the two bounded passes may read history (F142)")
    assert s.count("from public.product_price_history") == 3
    assert "distinct on" not in s and "partition by" not in s, (
        f"{name}: sorting the whole year again (F142)")


def test_one_row_per_product_and_day_is_still_guaranteed():
    # 0028 reads recorded_at order as day order and does not de-duplicate.
    sql = squash(LINE_COMMENT.sub("", "\n".join(
        (MIGRATIONS / n).read_text() for n in apply_order())))
    assert re.search(r"create unique index if not exists product_price_history_product_day_uidx "
                     r"on public\.product_price_history \(product_id, \(\(?recorded_at::date\)?\)\)", sql)
    assert not re.search(r"drop index[^;]*product_price_history_product_day_uidx", sql)


def test_anchors_are_index_probes():
    name, body = effective("get_market_product_returns")
    s = squash(body)
    assert s.count("left join lateral") == 7, f"{name}: expected the newest price and six anchors"
    assert s.count("order by h.recorded_at desc limit 1") == 7
    for bound in ("< current_date ", "< current_date - 6 ", "< current_date - 29 ",
                  "< current_date - 89 ", "< current_date - 179 ",
                  "< current_date - 364 "):
        assert "h.recorded_at " + bound in s, f"{name}: anchor bound {bound!r} missing"


def test_return_anchors_have_a_maximum_age():
    # Return anchor tolerances (0028 and 0054 headers): 7 days for 7d and 30d,
    # 14 days for 90d, 180d and 365d, so the lower bound is
    # current_date - (N + tol). WP25 greps 0028 for these literals.
    name, body = effective("get_market_product_returns")
    s = squash(body)
    for upper, lower in (("6", "14"), ("29", "37"), ("89", "104"),
                         ("179", "194"), ("364", "379")):
        probe = (f"h.recorded_at < current_date - {upper} "
                 f"and h.recorded_at >= current_date - {lower} ")
        assert probe in s, f"{name}: anchor-age bound {probe!r} missing"
    # 1d compares today with yesterday.
    assert ("h.recorded_at < current_date and h.recorded_at >= current_date - 1 "
            "order by") in s, f"{name}: the 1d anchor must be yesterday's price"


def test_a_return_needs_a_price_after_the_day_it_starts_from():
    # Otherwise the newest price is its own anchor and the return a made-up 0%.
    name, body = effective("get_market_product_returns")
    s = squash(body)
    for alias, first_day in (("a1", "current_date"), ("a7", "current_date - 6"),
                             ("a30", "current_date - 29"), ("a90", "current_date - 89"),
                             ("a180", "current_date - 179"), ("a365", "current_date - 364")):
        assert re.search(rf"\) {alias} on newest\.recorded_at >= {first_day}( left| where)", s), (
            f"{name}: {alias} can be the current price itself")


def test_summaries_compute_only_what_they_return():
    name, body = effective("get_market_product_summaries")
    s = squash(body)
    assert "public.get_market_product_returns()" in s
    assert "get_market_product_metrics" not in s, (
        f"{name}: volatility, drawdown and trend are computed and thrown away (F142)")


@pytest.mark.parametrize("fn", ["get_market_product_summaries", "get_set_analytics"])
def test_newest_price_is_one_probe_per_product(fn):
    name, body = effective(fn)
    s = squash(body)
    assert "order by h.recorded_at desc limit 1 ) lp on true" in s
    assert s.count("from public.product_price_history") == 1
    assert "distinct on" not in s, f"{name}: DISTINCT ON walks the whole history (F142)"


@pytest.mark.parametrize("cte, fn", [
    ("new_returns", "get_market_product_returns"),
    ("new_metrics", "get_market_product_metrics"),
    ("new_summaries", "get_market_product_summaries"),
    ("new_sets", "get_set_analytics"),
    ("new_volume", "get_market_product_volume_metrics")])
def test_live_check_compares_the_shipped_bodies(cte, fn):
    # The owner decides on this script's answer, so its pasted copies must be
    # the bodies in 0027 and 0028 (which later migrations may supersede).
    source = ("0027_bounded_volume_metrics.sql" if cte == "new_volume"
              else "0028_bounded_market_metrics.sql")
    sql = LINE_COMMENT.sub("", (MIGRATIONS / source).read_text())
    body = re.search(r"FUNCTION public\." + fn + r"\(\)\s*RETURNS.*?AS \$\$(.*?);\s*\$\$",
                     sql, re.S).group(1)
    body = (body.replace("public.get_market_product_returns()", "new_returns")
                .replace("public.get_market_product_metrics()", "new_metrics"))
    script = (MIGRATIONS.parent / "audits/remediation/sql/WP10-live-vs-new-readonly.sql").read_text()
    assert f"{cte} as materialized ( {squash(body).strip()} )," in squash(LINE_COMMENT.sub("", script))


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


def test_anon_may_execute_the_returns_helper():
    # Its callers are SECURITY INVOKER and the site calls them as anon.
    text = squash(LINE_COMMENT.sub("", "\n".join(
        (MIGRATIONS / n).read_text() for n in apply_order())))
    assert re.search(r"grant execute on function public\.get_market_product_returns\(\) "
                     r"to public, anon", text)


@pytest.mark.parametrize("fn", ["get_market_product_returns",
                                "get_market_product_metrics",
                                "get_market_product_summaries",
                                "get_set_analytics",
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
