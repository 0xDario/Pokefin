import logging

import pytest
import requests

import revalidate_hook as hook

SECRET = "x" * 40
URL = "https://pokefin.example/api/revalidate"


class FakeResponse:
    def __init__(self, status_code, headers=None, text=""):
        self.status_code = status_code
        self.headers = headers or {}
        self.text = text


class FakeSession:
    def __init__(self, response=None, exc=None):
        self.response = response
        self.exc = exc
        self.calls = []

    def post(self, url, **kwargs):
        self.calls.append((url, kwargs))
        if self.exc:
            raise self.exc
        return self.response


@pytest.fixture
def configured(monkeypatch):
    monkeypatch.setenv("REVALIDATE_URL", URL)
    monkeypatch.setenv("REVALIDATE_SECRET", SECRET)


def test_skips_when_not_configured(monkeypatch):
    monkeypatch.delenv("REVALIDATE_URL", raising=False)
    monkeypatch.delenv("REVALIDATE_SECRET", raising=False)
    session = FakeSession(FakeResponse(200))
    assert hook.trigger_site_revalidation(session=session) == hook.SKIPPED
    assert session.calls == []


def test_posts_the_secret_header_without_following_redirects(configured):
    session = FakeSession(FakeResponse(200))
    assert hook.trigger_site_revalidation(session=session) == hook.DONE
    url, kwargs = session.calls[0]
    assert url == URL
    assert kwargs["headers"] == {"x-revalidate-secret": SECRET}
    assert kwargs["allow_redirects"] is False
    assert kwargs["timeout"] == hook.REVALIDATE_TIMEOUT_SECONDS


@pytest.mark.parametrize("status, outcome", [
    *((status, hook.REFUSED) for status in (301, 307, 308, 401, 403, 404)),
    *((status, hook.FAILED) for status in (408, 429, 500, 502, 503)),
])
def test_only_a_refusal_that_repeats_is_an_error(configured, caplog, status, outcome):
    assert hook.trigger_site_revalidation(session=FakeSession(FakeResponse(status))) == outcome
    assert [r.levelname for r in caplog.records] == ["ERROR" if outcome == hook.REFUSED else "WARNING"]
    assert str(status) in caplog.text


def test_a_website_without_the_secret_looks_for_itself(configured, caplog):
    caplog.set_level(logging.INFO)
    answer = FakeResponse(503, text='{"error":"Revalidation is not configured"}')
    assert hook.trigger_site_revalidation(session=FakeSession(answer)) == hook.SKIPPED
    assert [r.levelname for r in caplog.records] == ["INFO"]
    assert "every five minutes" in caplog.text


@pytest.mark.parametrize("missing", ["REVALIDATE_URL", "REVALIDATE_SECRET"])
def test_half_of_the_setting_is_an_error(configured, monkeypatch, caplog, missing):
    monkeypatch.delenv(missing)
    session = FakeSession(FakeResponse(200))
    assert hook.trigger_site_revalidation(session=session) == hook.REFUSED
    assert session.calls == []
    assert f"{missing} is not set" in caplog.text


@pytest.mark.parametrize("exc", [requests.ConnectionError("boom"), requests.Timeout("slow")])
def test_network_errors_never_raise(configured, exc):
    assert hook.trigger_site_revalidation(session=FakeSession(exc=exc)) == hook.FAILED


@pytest.mark.parametrize("inside", ["\n", "\r\n", "\u2019"])
def test_a_secret_that_cannot_be_sent_is_not_printed(monkeypatch, caplog, inside):
    monkeypatch.setenv("REVALIDATE_URL", URL)
    monkeypatch.setenv("REVALIDATE_SECRET", f"first{inside}second")
    assert hook.trigger_site_revalidation() == hook.REFUSED
    assert "REVALIDATE_SECRET" in caplog.text
    assert "first" not in caplog.text and "second" not in caplog.text


@pytest.mark.parametrize("url", [
    "http://pokefin.example/api/revalidate", "pokefin.example/api/revalidate", "https://[pokefin.example/api",
])
def test_an_address_that_is_not_https_is_refused_without_a_request(monkeypatch, url):
    monkeypatch.setenv("REVALIDATE_URL", url)
    monkeypatch.setenv("REVALIDATE_SECRET", SECRET)
    session = FakeSession(FakeResponse(200))
    assert hook.trigger_site_revalidation(session=session) == hook.REFUSED
    assert session.calls == []


def test_allows_http_localhost(monkeypatch):
    monkeypatch.setenv("REVALIDATE_URL", "http://localhost:3000/api/revalidate")
    monkeypatch.setenv("REVALIDATE_SECRET", SECRET)
    assert hook.trigger_site_revalidation(session=FakeSession(FakeResponse(200))) == hook.DONE


def test_never_logs_the_secret(configured, caplog):
    caplog.set_level(logging.DEBUG)
    for response in (FakeResponse(200), FakeResponse(401), FakeResponse(308, {"location": "https://x"})):
        hook.trigger_site_revalidation(session=FakeSession(response))
    hook.trigger_site_revalidation(session=FakeSession(exc=requests.Timeout("slow")))
    assert SECRET not in caplog.text


@pytest.mark.parametrize(
    "rate_stored,prices_ok,updated_count,expected",
    [
        (False, True, 0, False),
        (True, True, 0, True),
        (False, True, 3, True),
        (True, False, 5, False),
    ],
)
def test_should_revalidate_site(rate_stored, prices_ok, updated_count, expected):
    assert hook.should_revalidate_site(rate_stored, prices_ok, updated_count) is expected


@pytest.mark.parametrize("prices_ok", [True, False])
def test_sales_and_listings_alone_are_worth_a_refresh(prices_ok):
    assert hook.should_revalidate_site(False, prices_ok, 0, history_rows=5) is prices_ok
