"""
Static guard: the data export must keep every part it has.

export_my_data() lists its columns by hand, and several migrations replace the
whole function. One written from an older body silently drops what a later one
added: that is how recipes lost their currency (WP06 residual) and why the
export never held the account events, although /account and /privacy offer a
copy of the records we hold.

Only the effective definition is checked, as in test_migration_volatility.py.
"""
import re

import pytest

from tests.test_migration_volatility import MIGRATIONS, apply_order

KEYS = [
    "profile", "account", "portfolios", "holdings", "lots", "box_recipes",
    "account_events", "sign_in_log", "sessions",
    # A holding and a pack that a person can recognise, and amounts with a unit.
    "product_name", "purchase_price", "purchase_currency", "currency", "packs",
]


def effective_definition():
    found = None
    for name in apply_order():
        sql = (MIGRATIONS / name).read_text()
        match = re.search(
            r"CREATE OR REPLACE FUNCTION public\.export_my_data\(\).*?AS (\$\w*\$)(.*?)\1", sql, re.S)
        if match:
            found = (name, match.group(2))
    return found


@pytest.mark.parametrize("key", KEYS)
def test_the_export_keeps_every_part(key):
    name, body = effective_definition()
    assert f"'{key}'," in body, f"{name} drops '{key}' from the data export"


def test_no_secret_is_exported():
    _, body = effective_definition()
    for secret in ("encrypted_password", "_token", "token_hash", "hmac_key", "client_idempotency_key"):
        assert secret not in body
