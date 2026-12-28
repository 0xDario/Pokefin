#!/usr/bin/env python3
"""
Unit tests for the weekly report's table markup in generate_weekly_report.py

These tests cover:
- build_html(...): every body row matches its header, cell for cell
- the best set of the year, signs, wording, and the bounded PDF render

Run with: python -m pytest tests/test_weekly_report.py -v
"""
import os
import re
import subprocess
import sys
from datetime import date, timedelta
from html.parser import HTMLParser
from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest

# Mock external dependencies before importing the generator
sys.modules['secretsFile'] = MagicMock()
sys.modules['secretsFile'].SUPABASE_URL = 'https://test.supabase.co'
sys.modules['secretsFile'].SUPABASE_KEY = 'test-key'

import generate_weekly_report as report  # noqa: E402


class _Tables(HTMLParser):
    """Collect each table as rows of (tag, is_text_column) cells."""

    def __init__(self):
        super().__init__()
        self.tables = []

    def handle_starttag(self, tag, attrs):
        if tag == "table":
            self.tables.append([])
        elif tag == "tr":
            self.tables[-1].append([])
        elif tag in ("th", "td"):
            classes = (dict(attrs).get("class") or "").split()
            self.tables[-1][-1].append((tag, "txt" in classes))


def _category(name, n_1y=4):
    return {"type": name.lower().replace(" ", "_"), "category": name, "n": 120,
            "1m": 1.2, "n_1m": 120, "3m": -0.2, "n_3m": 61,
            "6m": 11.0, "n_6m": 8, "1y": None, "n_1y": n_1y}


def _product(window):
    return {"set_name": "Roaring Skies", "category": "Elite Trainer Box",
            "variant": None, "end_price": 7900.0, window: 187.0}


def _render():
    cats = [_category("ex Box"), _category("Booster Pack")]
    sets_rows = [
        {"set_name": "Evolutions", "release_date": "2016-11-02",
         "avg_3m": 14.0, "avg_6m": 35.0, "avg_1y": 62.0},
        {"set_name": "Pokemon GO", "release_date": None,
         "avg_3m": None, "avg_6m": 21.0, "avg_1y": None},
    ]
    tops = {"1y": [_product("1y")], "6m": [_product("6m")]}
    meta = {"n_products": 305, "n_sets": 65, "n_obs": 167632,
            "earliest": "Feb 3, 2025", "excluded": 5}
    return report.build_html(date(2026, 11, 20), [], cats, sets_rows, tops, meta)


def test_body_rows_match_their_header():
    """A cell that is missing, extra or aligned unlike its header shifts the
    figures out from under their labels."""
    parser = _Tables()
    parser.feed(_render())

    assert len(parser.tables) == 4
    for table in parser.tables:
        header, *body = table
        assert body
        for row in body:
            assert len(row) == len(header)
            assert [txt for _, txt in row] == [txt for _, txt in header]


def test_count_slot_fits_widest_sample_size():
    assert 'style="--n-digits:3;"' in _render()


# --------------------------------------------------------------------------- #
# Best set of the year
# --------------------------------------------------------------------------- #
META = {"n_products": 40, "n_sets": 12, "n_obs": 1000, "earliest": "Feb 3, 2025", "excluded": 2}


def _set_products(name, m6, y1, n=3, kind="Main Series"):
    return [{"pid": f"{name}{i}", "set_name": name, "type": "booster_box", "category": "Booster Box",
             "variant": None, "release_date": "2024-01-01", "expansion_type": kind, "set_id": name, "end_price": 100.0,
             "distinct_prices": 50, "1m": 1.0, "3m": 2.0, "6m": m6, "1y": y1} for i in range(n)]


def _edition(products):
    cats, sets_rows = report.category_table(products), report.set_table(products)
    tops = {w: report.top_products(products, w) for w in ("1y", "6m")}
    return report.build_html(date(2026, 12, 24), products, cats, sets_rows, tops, META), sets_rows


def _text(doc):
    return re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", doc.split("</style>")[1]))


def _risers():
    """Eleven sets with a better half-year than the set that won the year."""
    products = [p for i in range(11) for p in _set_products(f"Riser{i}", 52.0 + i, 60.0)]
    return products + _set_products("Winner", 10.0, 500.0)


def test_top_set_of_the_year_is_picked_from_every_set(tmp_path):
    doc, sets_rows = _edition(_risers())
    assert "+500% Top Set 1-Yr: Winner" in _text(doc)
    summary = report.write_summary(tmp_path / "s.json", date(2026, 12, 24), [], sets_rows, {}, META)
    assert summary["best_set_1y"] == {"set_name": "Winner", "avg_1y": 500.0}


def test_set_table_still_prints_nine_rows_by_six_month_return():
    doc, _ = _edition(_risers())
    table = doc.split("<caption>Best sets")[1].split("</table>")[0]
    assert table.count("<tr><td>") == report.SETS_SHOWN == 9
    assert "Riser10" in table and "Riser1<" not in table


def test_one_product_cannot_make_the_best_set_of_the_year():
    lucky = _set_products("Lucky", 5.0, None)
    lucky[0]["1y"] = 900.0
    _, sets_rows = _edition(_set_products("Steady", 6.0, 20.0) + lucky)
    assert report.best_set_1y(sets_rows)["set_name"] == "Steady"


# --------------------------------------------------------------------------- #
# Signs
# --------------------------------------------------------------------------- #
@pytest.mark.parametrize("value, text", [(11.6, "+12%"), (-11.4, "-11%"), (0.4, "0%"), (-0.4, "0%"), (0.0, "0%")])
def test_signs_agree_in_the_pdf_and_the_email(value, text):
    import send_weekly_email
    assert report.pct_text(value) == text
    assert send_weekly_email.pct(value) == text


def test_a_falling_market_is_printed_as_falling():
    doc, _ = _edition(_set_products("Down", -12.0, -20.0) + _set_products("Flat", -0.3, 0.3))
    text = _text(doc)
    assert "+-" not in text and "-0%" not in text and "+0%" not in text
    assert '<td class="neg">-20%</td>' in doc


# --------------------------------------------------------------------------- #
# Wording
# --------------------------------------------------------------------------- #
def test_claims_come_from_the_table():
    doc, _ = _edition(_set_products("Alpha", 30.0, 10.0) + _set_products("Beta", 20.0, 40.0, kind="Special Expansion"))
    text = _text(doc)
    assert "Over six months Alpha leads at +30% on average; over a year Beta leads at +40%." in text
    assert "by type: Main Series 1, Special Expansion 1." in text
    for claim in ("Out-of-Print Effect", "most reliable edge", "anniversary", "at right", "archetypes"):
        assert claim not in text


@pytest.mark.parametrize("labels", [
    {"booster_bundle": "Booster Bundle", "etb": "Elite Trainer Box", "booster_box": "Booster Box"},
    {"booster_bundle": "Bundle", "etb": "ETB", "booster_box": "Booster Box Display"},
    {"booster_bundle": None, "etb": None, "booster_box": None},
])
def test_rewording_a_product_type_keeps_the_front_page_figures(labels):
    """The three figures went by the label, so a new wording printed n/a in their place."""
    today = report.utc_today()
    # What a product costs now, half a year and a year after it cost 100.
    prices = {"booster_bundle": (117.0, 100.0, 90.0), "etb": (126.0, 110.0, 100.0), "booster_box": (111.0, 100.0, 80.0)}
    types = {i: {"id": i, "name": name, "label": label} for i, (name, label) in enumerate(labels.items())}
    products = {i: {"id": i, "set_id": 1, "product_type_id": i % 3, "active": True} for i in range(9)}
    history = [{"product_id": i, "usd_price": price, "recorded_at": str(today - timedelta(days=days))}
               for i in products for days, price in zip((0, 180, 365), prices[types[i % 3]["name"]])]
    anchor, per_product = report.compute_returns(types, {1: {"id": 1, "name": "Evolutions"}}, products, history)
    cats = report.category_table(per_product)
    text = _text(report.build_html(anchor, per_product, cats, report.set_table(per_product),
                                   {w: report.top_products(per_product, w) for w in ("1y", "6m")}, META))
    assert "+17% Bundle 6-Mo" in text and "+26% ETB 1-Year" in text and "+11% Booster Box 6-Mo" in text
    assert [c["category"] for c in cats] == [labels[c["type"]] or c["type"] for c in cats]


def test_no_set_qualifies():
    doc, _ = _edition(_set_products("Tiny", 30.0, 10.0, n=2))
    assert "Too few sets cleared the sample threshold" in doc


def test_source_and_disclaimer():
    doc = _render()
    assert "Figures are TCGplayer Market Price in USD" in doc
    assert ("Market data for information only, not financial advice. "
            "Past prices do not predict future prices.") in doc
    assert "TCGplayer is a trademark of TCGplayer, Inc." in doc
    for old in ("TCGPlayer", "likely", "internal analytical report", "invest accordingly", "&mdash;", "\u2014"):
        assert old not in doc


# --------------------------------------------------------------------------- #
# PDF render (review F137)
# --------------------------------------------------------------------------- #
class TestStalePrices:
    """A few products that still get a price must not make an old edition look current."""

    def _main(self, tmp_path, current, old, days):
        today = report.utc_today()
        products = {i: {"id": i, "set_id": 1, "product_type_id": 1, "active": True} for i in range(current + old)}
        products[999] = {"id": 999, "set_id": 1, "product_type_id": 1, "active": False}
        history = [
            {"product_id": i, "usd_price": 100.0 + age, "recorded_at": str(today - timedelta(days=age))}
            for i in products for age in ((0, 40) if i < current else (days, days + 40))
        ]
        data = ({1: {"id": 1, "name": "booster_box", "label": "Booster Box"}}, {1: {"id": 1, "name": "Evolutions"}}, products, history)
        with patch.object(report, "load_data", return_value=data), \
             patch.object(report, "OUT_DIR", str(tmp_path)), \
             patch.object(report, "render_pdf", side_effect=lambda _, pdf: bool(open(pdf, "w").close()) or True):
            return report.main()

    @pytest.mark.parametrize("days", [4, 20])
    def test_no_edition_when_a_quarter_of_the_products_went_quiet(self, tmp_path, capsys, days):
        assert self._main(tmp_path, current=30, old=10, days=days) == 1
        assert "Price data is stale: 10 of 40 products" in capsys.readouterr().err
        assert list(tmp_path.iterdir()) == []

    def test_a_few_quiet_products_are_normal(self, tmp_path):
        assert self._main(tmp_path, current=31, old=9, days=20) == 0

    def test_nor_when_every_price_is_old(self, tmp_path):
        assert self._main(tmp_path, current=0, old=12, days=4) == 1


class TestRenderPdf:
    def _render(self, tmp_path, wait=(0,), create_pdf=True, popen_error=None, euid=1000):
        pdf, page = tmp_path / "out.pdf", tmp_path / "in.html"
        page.write_text("<html></html>")
        seen = {}

        def popen(cmd, **kwargs):
            if popen_error:
                raise popen_error
            seen.update(kwargs, cmd=cmd)
            if create_pdf:
                pdf.write_bytes(b"%PDF-1.7")
            return MagicMock(pid=4242, **{"wait.side_effect": list(wait)})

        with patch.object(report, "find_chrome", return_value="/usr/bin/google-chrome"), \
             patch.object(report.subprocess, "Popen", side_effect=popen), \
             patch.dict(os.environ, {"SMTP_PASS": "p"}), \
             patch.object(report.os, "geteuid", return_value=euid, create=True), \
             patch.object(report.os, "killpg", create=True) as killpg:
            return report.render_pdf(str(page), str(pdf)), seen, killpg, pdf

    def test_success(self, tmp_path):
        ok, seen, killpg, _ = self._render(tmp_path)
        assert ok is True
        killpg.assert_not_called()
        profile = next(a for a in seen["cmd"] if a.startswith("--user-data-dir=")).split("=", 1)[1]
        assert not os.path.exists(profile)
        assert seen["start_new_session"] is True
        assert "SMTP_PASS" not in seen["env"]
        assert "--no-sandbox" not in seen["cmd"]

    def test_root_needs_no_sandbox(self, tmp_path):
        assert "--no-sandbox" in self._render(tmp_path, euid=0)[1]["cmd"]

    def test_a_hung_chrome_is_killed(self, tmp_path):
        ok, _, killpg, _ = self._render(
            tmp_path, wait=[subprocess.TimeoutExpired("chrome", 180), 0], create_pdf=False)
        assert ok is False
        killpg.assert_called_once()

    @pytest.mark.parametrize("kwargs", [{"wait": (1,)}, {"popen_error": FileNotFoundError("chrome")}])
    def test_a_failed_chrome_is_reported(self, tmp_path, kwargs):
        assert self._render(tmp_path, **kwargs)[0] is False

    def test_an_earlier_pdf_is_not_reported_as_new(self, tmp_path):
        (tmp_path / "out.pdf").write_bytes(b"%PDF old")
        ok, _, _, pdf = self._render(tmp_path, create_pdf=False)
        assert ok is False
        assert not pdf.exists()


class TestEmailSettings:
    SETTINGS = {
        "REPORT_EMAIL_TO": "a@example.com, b@example.com",
        "REPORT_EMAIL_FROM": "Pokefin Weekly <weekly@example.com>",
        "SMTP_HOST": "smtp.example.com", "SMTP_USER": "login", "SMTP_PASS": "abcd efgh",
    }

    def _send(self, tmp_path, monkeypatch, settings):
        import send_weekly_email
        for name in (*send_weekly_email.REQUIRED, "SMTP_PORT"):
            monkeypatch.delenv(name, raising=False)
        for name, value in settings.items():
            monkeypatch.setenv(name, value)
        pdf = tmp_path / "edition.pdf"
        pdf.write_bytes(b"%PDF-1.4")
        with patch.object(send_weekly_email.smtplib, "SMTP") as smtp:
            server = smtp.return_value.__enter__.return_value
            server.send_message.return_value = {}
            return send_weekly_email.main(["send_weekly_email.py", str(pdf)]), server

    def test_the_readme_example_is_sent_to_both(self, tmp_path, monkeypatch):
        code, server = self._send(tmp_path, monkeypatch, self.SETTINGS)
        assert code == 0
        server.login.assert_called_once_with("login", "abcd efgh")
        message = server.send_message.call_args.args[0]
        assert [a.addr_spec for a in message["To"].addresses] == ["a@example.com", "b@example.com"]
        assert message["From"].addresses[0].addr_spec == "weekly@example.com"

    def test_nothing_set_up_is_normal(self, tmp_path, monkeypatch):
        assert self._send(tmp_path, monkeypatch, {})[0] == 2

    @pytest.mark.parametrize("lost", SETTINGS)
    def test_a_setting_that_got_lost_is_an_error(self, tmp_path, monkeypatch, capsys, lost):
        """The shell empties a value with an unquoted space; nobody noticed that the emails stopped."""
        code, server = self._send(tmp_path, monkeypatch, {**self.SETTINGS, lost: ""})
        assert code == 1 and not server.send_message.called
        assert f"{lost} missing or empty" in capsys.readouterr().err


def test_the_windows_reach_back_as_far_as_the_site_does():
    # After a hole in the history the paper otherwise prints a return for
    # which the product's page says that there is no price to compare with.
    source = Path(__file__).resolve().parents[1] / "frontend" / "app" / "lib" / "marketMath.ts"
    rule = re.search(r"return days <= (\d+) \? (\d+) : (\d+);", source.read_text(encoding="utf-8"))
    assert rule, "returnAnchorToleranceDays() is written in another way now: update this test"
    limit, short, long = map(int, rule.groups())
    assert [(days, tolerance) for _label, days, tolerance in report.WINDOWS] == [
        (days, short if days <= limit else long) for days in (30, 90, 180, 365)
    ]
