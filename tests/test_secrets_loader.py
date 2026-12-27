import pytest

import secrets_loader

URL = "https://project.supabase.example"


@pytest.fixture(autouse=True)
def settings(monkeypatch):
    monkeypatch.setenv("SUPABASE_URL", URL)
    monkeypatch.setenv("SUPABASE_SERVICE_ROLE_KEY", "sb_secret_abc")
    monkeypatch.setenv("SHOPIFY_STORE_DOMAIN", "shop.example")
    monkeypatch.setenv("SHOPIFY_ADMIN_API_TOKEN", "shpat_abc")


@pytest.mark.parametrize("end", ["", "\r", "\n", " "])
def test_what_an_editor_leaves_behind_a_value_does_not_count(monkeypatch, end):
    monkeypatch.setenv("SUPABASE_URL", URL + end)
    monkeypatch.setenv("SUPABASE_SERVICE_ROLE_KEY", "sb_secret_abc" + end)
    assert secrets_loader.load_supabase_credentials() == (URL, "sb_secret_abc")


@pytest.mark.parametrize("inside", ["\n", "\r\n", "\0", "\u2019"])
@pytest.mark.parametrize("name, load", [
    ("SUPABASE_SERVICE_ROLE_KEY", secrets_loader.load_supabase_credentials),
    ("SHOPIFY_ADMIN_API_TOKEN", secrets_loader.load_shopify_credentials),
])
def test_a_key_that_cannot_be_sent_is_named_and_not_printed(monkeypatch, name, load, inside):
    """The HTTP client refuses such a key with a message that quotes it."""
    # os.environ takes no NUL, but secretsFile.py can hold one.
    monkeypatch.setattr(secrets_loader.os, "environ", {**secrets_loader.os.environ, name: f"first{inside}second"})
    with pytest.raises(RuntimeError) as refused:
        load()
    assert name in str(refused.value)
    assert "first" not in str(refused.value) and "second" not in str(refused.value)
