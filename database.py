"""
How the scraper and the tools talk to Supabase: one place for the time limit,
and one for telling a failure that passes from a request the database refuses.
"""

import httpx
import supabase

# The library waits 120 s by default. A database that stopped answering then
# held the scraper for up to an hour per product (each failed batch was sent
# again row by row), and the run lock kept every later run from starting.
REQUEST_TIMEOUT_SECONDS = 30


def connect(url: str, key: str):
    """A Supabase client whose requests give up after REQUEST_TIMEOUT_SECONDS."""
    return supabase.create_client(
        url, key, options=supabase.ClientOptions(postgrest_client_timeout=REQUEST_TIMEOUT_SECONDS)
    )


# How is_passing_failure reads an error.
#
# postgrest-py raises APIError for every non-2xx and throws the HTTP status
# away, so `code` is whichever of two unrelated things the response body
# happened to contain: when the body is not JSON, generate_default_error_message
# puts the HTTP status there as an int; when it IS JSON — which is what
# PostgREST returns for a 500 — it is a PostgreSQL SQLSTATE ('XX000') or a
# PostgREST identifier ('PGRST116'). Reading one as the other is why this has
# to look at both. The library retries on its own, but only 503 and 520 on GET
# (send_with_retry / should_retry, MAX_RETRIES=3), so 500, 502 and 504 reach us
# unretried.
RETRYABLE_SQLSTATE_CLASSES = frozenset({
    "08",  # connection_exception
    "40",  # transaction_rollback - deadlock, serialization failure
    "53",  # insufficient_resources - out of memory, too many connections
    "55",  # object_not_in_prerequisite_state - lock timeout
    "57",  # operator_intervention - query_canceled, admin_shutdown
    "58",  # system_error - I/O
    "XX",  # internal_error
})

# PostgREST's own identifiers carry no status once APIError has dropped it, so
# the transient ones have to be named. Group 0 is connectivity and group X is
# an internal fault in its database driver; every other group is a request,
# schema-cache or JWT problem that will fail the same way every time.
# PGRST003 is the one that matters most in practice: a pool-acquisition
# timeout, returned as 504, which the client library's own retry does not
# cover because it only retries 503 and 520.
RETRYABLE_PGRST_CODES = frozenset({
    "PGRST000",  # 503 could not connect to the database
    "PGRST001",  # 503 could not connect, internal error
    "PGRST002",  # 503 could not connect while building the schema cache
    "PGRST003",  # 504 timed out waiting for a pool connection
    "PGRSTX00",  # 500 internal error in the connection library
})

# Supabase's gateway answers a 502, 503 or 504 of its own with JSON that has a
# message and no code. Its refusals ("Invalid API key") look the same but for
# the words.
GATEWAY_OUTAGE_WORDS = ("upstream", "ring-balancer", "name resolution failed")


def _http_status(exc: Exception) -> int | None:
    """The HTTP status behind an exception, where one is recoverable."""
    status = getattr(getattr(exc, "response", None), "status_code", None)
    if isinstance(status, int):  # httpx.HTTPStatusError, if it ever surfaces
        return status
    code = getattr(exc, "code", None)
    if isinstance(code, int) and not isinstance(code, bool):
        return code
    # Length is what separates a status from a SQLSTATE: '500' is three
    # digits, '08006' and '57014' are five.
    if isinstance(code, str) and len(code) == 3 and code.isdigit():
        return int(code)
    return None


def _error_code(exc: Exception) -> str | None:
    code = getattr(exc, "code", None)
    return code.strip().upper() if isinstance(code, str) else None


def is_passing_failure(exc: Exception) -> bool:
    """
    True when the database was away or overloaded: no connection, a time-out,
    a 429 or a 5xx. The same request can work later, and splitting it into
    smaller ones does not help. False when it refused this request itself.
    """
    if isinstance(exc, httpx.TransportError):
        return True
    status = _http_status(exc)
    if status is not None:
        return status in (408, 429) or 500 <= status < 600
    code = _error_code(exc)
    if code is None:
        message = str(getattr(exc, "message", None) or "").lower()
        return any(words in message for words in GATEWAY_OUTAGE_WORDS)
    if code.startswith("PGRST"):
        return code in RETRYABLE_PGRST_CODES
    # A SQLSTATE is five characters; its first two are the condition class.
    return len(code) == 5 and code[:2] in RETRYABLE_SQLSTATE_CLASSES
