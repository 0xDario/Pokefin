"""
How this repository starts Chrome: without secrets in its environment, and with
its sandbox. Used by main.py (product pictures) and generate_weekly_report.py
(the PDF).
"""

import os

# Environment variables that never reach chromedriver or Chrome (review F082).
# run_scraper.sh and run_weekly_report.sh export the whole env file, and Chrome
# renders third-party pages; a compromised renderer must not find the
# service-role key in /proc/self/environ. This is the complement, not the main
# control: an UNSANDBOXED renderer runs as the same user and can read
# ~/.config/pokefin/env directly, so keeping the sandbox is what contains it.
_DENY_PREFIXES = (
    "SUPABASE_", "SMTP_", "SHOPIFY_", "REPORT_EMAIL", "REVALIDATE_",
    "TELEGRAM_", "POKEFIN_", "AWS_", "GITHUB_", "GH_",
)
_DENY_MARKERS = (
    "SECRET", "TOKEN", "PASSWORD", "PASSWD", "_PASS", "_KEY", "CREDENTIAL",
    "DATABASE_URL",
)


def scrubbed_browser_env(environ=None):
    """
    Copy of the environment without secrets. Never empty: Selenium's Service
    treats a falsy env as "use os.environ".
    """
    source = os.environ if environ is None else environ
    clean = {}
    for name, value in source.items():
        upper = name.upper()
        if upper.startswith(_DENY_PREFIXES):
            continue
        if any(marker in upper for marker in _DENY_MARKERS):
            continue
        clean[name] = value
    return clean or {"PATH": os.defpath}


def chrome_needs_no_sandbox():
    """
    True only when Chrome cannot use its sandbox: the process runs as root, or
    the operator forced it with POKEFIN_CHROME_NO_SANDBOX=1 (a host whose
    kernel blocks the sandbox). Everyone else keeps the sandbox.
    """
    if os.environ.get("POKEFIN_CHROME_NO_SANDBOX") == "1":
        return True
    geteuid = getattr(os, "geteuid", None)
    return geteuid is not None and geteuid() == 0
