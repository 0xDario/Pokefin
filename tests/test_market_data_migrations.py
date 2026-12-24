"""
Static guards for the market figures (migrations 0037, 0054 and 0055), read from
the effective definition of each function. No database is needed.

Run with: python -m pytest tests/test_market_data_migrations.py -v
"""
import re

import pytest

from .test_wp10_market_rpc_bounds import LINE_COMMENT, MIGRATIONS, effective, squash

SCRIPT = MIGRATIONS.parent / "audits/remediation/sql/market-data-live-vs-new-readonly.sql"


def test_volume_trend_needs_two_complete_windows():
    name, body = effective("get_market_product_volume_metrics")
    s = squash(body)
    prior = s[:s.index("end as units_sold_prior_30d")]
    prior = prior[prior.rindex("case when sa.days_30d is null"):]
    assert "sa.days_30d < 28 or sa.days_30d <> sa.span_30d then null" in prior
    assert "else" not in prior.replace("null when", ""), (
        f"{name}: a partial window must give no baseline")
    # Neither source may reach back past the release.
    assert "ap.release_date <= wa.anchor_day - 59) then sa.prior_30d_day" in prior
    assert "ap.release_date <= wa.anchor_day - 63) then sa.prior_30d_week" in prior


def test_volume_windows_end_before_the_partial_bucket():
    name, body = effective("get_market_product_volume_metrics")
    s = squash(body)
    assert "then least(df.newest_day_bucket - 1, current_date - 1) else current_date - 1" in s
    agg = s[s.index("sales_agg as ("):s.index("latest_listings as (")]
    assert agg.count("current_date") == 1, f"{name}: a window that does not follow the anchor"


def test_a_missing_return_is_not_counted_as_zero():
    name, body = effective("get_set_analytics")
    s = squash(body)
    assert "coalesce(avg(return_90d), 0)" not in s, f"{name}: momentum counts it as 0%"
    assert "is null then 0 else" not in s, f"{name}: the score counts it as average"
    assert "filter (where t.value is not null)" in s


@pytest.mark.parametrize("cte, fn", [
    ("new_returns", "get_market_product_returns"),
    ("new_metrics", "get_market_product_metrics"),
    ("new_sets", "get_set_analytics"),
    ("new_volume", "get_market_product_volume_metrics")])
def test_live_check_compares_the_shipped_bodies(cte, fn):
    # The owner decides on this script's answer.
    _, statement = effective(fn)
    body = re.search(r"AS \$\$(.*?);\s*\$\$", statement, re.S).group(1)
    body = (body.replace("public.get_market_product_returns()", "new_returns")
                .replace("public.get_market_product_metrics()", "new_metrics"))
    script = squash(LINE_COMMENT.sub("", SCRIPT.read_text()))
    assert f"{cte} as materialized ( {squash(body).strip()} )," in script
