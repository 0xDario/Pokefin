import logging

import pytest
import requests

import revalidate_hook as hook

SECRET = "x" * 40
URL = "https://pokefin.example/api/revalidate"


class FakeResponse:
    def __init__(self, status_code, headers=None):
        self.status_code = status_code
        self.headers = headers or {}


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
    assert hook.trigger_site_revalidation(session=session) is False
    assert session.calls == []


def test_posts_the_secret_header_without_following_redirects(configured):
    session = FakeSession(FakeResponse(200))
    assert hook.trigger_site_revalidation(session=session) is True
    url, kwargs = session.calls[0]
    assert url == URL
    assert kwargs["headers"] == {"x-revalidate-secret": SECRET}
    assert kwargs["allow_redirects"] is False
    assert kwargs["timeout"] == hook.REVALIDATE_TIMEOUT_SECONDS


@pytest.mark.parametrize("status", [301, 308, 401, 404, 429, 500, 503])
def test_non_200_is_a_logged_failure(configured, status):
    assert hook.trigger_site_revalidation(session=FakeSession(FakeResponse(status))) is False


def test_network_errors_never_raise(configured):
    session = FakeSession(exc=requests.ConnectionError("boom"))
    assert hook.trigger_site_revalidation(session=session) is False


def test_rejects_plain_http_to_a_remote_host(monkeypatch):
    monkeypatch.setenv("REVALIDATE_URL", "http://pokefin.example/api/revalidate")
    monkeypatch.setenv("REVALIDATE_SECRET", SECRET)
    session = FakeSession(FakeResponse(200))
    assert hook.trigger_site_revalidation(session=session) is False
    assert session.calls == []


def test_allows_http_localhost(monkeypatch):
    monkeypatch.setenv("REVALIDATE_URL", "http://localhost:3000/api/revalidate")
    monkeypatch.setenv("REVALIDATE_SECRET", SECRET)
    assert hook.trigger_site_revalidation(session=FakeSession(FakeResponse(200))) is True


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
