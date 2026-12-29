#!/usr/bin/env python3
"""
run_backup.sh and backup_database.py in a temporary home, with stand-ins for the
Supabase CLI, psql, Docker and cron. gpg is the real one.

Run with: python -m pytest tests/test_backup_database.py -v
"""
import importlib.util
import json
import os
import re
import shutil
import signal
import smtplib
import stat
import subprocess
import sys
import tarfile
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

import pytest

REPO_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO_ROOT))

PASSPHRASE = "five random words and more"
PASSWORD = "p@ss w/%rd$x"
NOW = datetime(2027, 3, 4, 6, 40, tzinfo=timezone.utc)
GPG, GPGCONF = shutil.which("gpg"), shutil.which("gpgconf")

DUMP = {
    "roles.sql": 'ALTER ROLE "anon" SET "statement_timeout" TO \'3s\';\n\nRESET ALL;\n',
    "schema.sql": 'CREATE TABLE IF NOT EXISTS "public"."products" (\n    "id" bigint\n);\n'
                  'CREATE TABLE IF NOT EXISTS "public"."box_recipes" (\n    "id" bigint\n);\n'
                  "--\n-- PostgreSQL database dump complete\n--\n\n-- \\unrestrict 5kVx\n",
    "data.sql": 'SET session_replication_role = replica;\n\n'
                'COPY "auth"."users" ("id", "email") FROM stdin;\n1\ta@example.com\n2\tb@example.com\n\\.\n\n'
                'COPY "public"."products" ("id", "name") FROM stdin;\n'
                + "".join(f"{n}\tRESET ALL;\\n{n}\n" for n in range(40)) + '\\.\n\n'
                'COPY "public"."box_recipes" ("id") FROM stdin;\n\\.\n\nRESET ALL;\n',
    "catalogue.txt": "column: products.id bigint\nrows: auth.users 2\nrows: box_recipes 0\nrows: products 40\n",
}

STAND_INS = {
    "npx": 'env >> "$HOME/environment"; echo "$*" >> "$HOME/arguments"; cp "$HOME/crontab" "$HOME/crontab-then" 2>/dev/null\n'
           '[ ! -f "$HOME/hang" ] || { echo $$ > "$HOME/hanging"; exec sleep 60; }\n'
           '[ ! -f "$HOME/broken" ] || { cat "$HOME/broken" >&2; exit 1; }\n'
           'cat "$HOME/dump/${@: -1}" > "${@: -1}"',
    "psql": '[ "$PGPASSWORD" = "$(cat "$HOME/password")" ] || { echo "psql: error: connection to server at \\"$PGHOST\\", port $PGPORT '
            'failed: FATAL:  password authentication failed for user \\"$PGUSER\\"" >&2; exit 2; }\n'
            'echo "$PGUSER $PGHOST $PGPORT $PGSSLMODE" >> "$HOME/connections"\n'
            'case "$*" in *catalogue.sql) cat "$HOME/dump/catalogue.txt" ;; *) echo "40 products, 2 members" ;; esac',
    "docker": "exit 0",
    "node": "exit 0",
    "crontab": 'if [ "$1" = -l ]; then cat "$HOME/crontab" 2>/dev/null || { echo "no crontab for owner" >&2; exit 1; }\n'
               'else cat > "$HOME/crontab"; fi',
}


class Clock(datetime):
    """Stands still, except for programs that are started on their own."""
    moment = NOW

    @classmethod
    def now(cls, tz=None):
        return cls.moment.astimezone(tz) if tz else cls.moment.replace(tzinfo=None)


class Computer:
    """A home with a checkout in it, set up or not."""

    def __init__(self, home, monkeypatch):
        self.home, self.repo, self.dumps = home, home / "pokefin", home / "pokefin-dumps"
        self.settings_file = home / ".config/pokefin/backup.json"
        self.alarm = home / ".config/pokefin/backup-alarm"
        (self.repo / "restore").mkdir(parents=True)
        for name in ("run_backup.sh", "load_env.sh", "backup_database.py", "send_weekly_email.py", "secrets_loader.py",
                     "restore/catalogue.sql"):
            shutil.copy(REPO_ROOT / name, self.repo / name)
        self.bin = home / "bin"
        self.bin.mkdir()
        for name, body in STAND_INS.items():
            (self.bin / name).write_text(f"#!/bin/bash\n{body}\n")
            (self.bin / name).chmod(0o755)
        os.symlink(GPG, self.bin / "gpg")
        (home / "dump").mkdir()
        for name, text in DUMP.items():
            (home / "dump" / name).write_text(text)
        (home / "password").write_text(PASSWORD)
        monkeypatch.setenv("HOME", str(home))
        monkeypatch.setenv("PATH", f"{self.bin}:/usr/bin:/bin")
        monkeypatch.setenv("SUPABASE_URL", "https://abcdef.supabase.co")
        monkeypatch.setenv("SUPABASE_SERVICE_ROLE_KEY", "sb_secret_scraper")
        for name in ("SMTP_HOST", "SMTP_USER", "SMTP_PASS", "REPORT_EMAIL_FROM"):
            monkeypatch.delenv(name, raising=False)
        spec = importlib.util.spec_from_file_location("backup_database", self.repo / "backup_database.py")
        self.module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.module)
        self.mails = []
        monkeypatch.setattr(self.module, "deliver", self.deliver)
        monkeypatch.setattr(self.module, "datetime", Clock)
        monkeypatch.setattr(Clock, "moment", NOW)
        self.dumps.mkdir()

    def deliver(self, message, host, port, user, password):
        if password == "re_wrong":
            raise smtplib.SMTPAuthenticationError(535, b"API key is invalid")
        self.mails.append((message["To"], message["Subject"], message.get_content(), (host, port, user, password)))

    def set_up(self, **changes):
        settings = {
            "database": {"host": "pooler", "port": 5432, "user": "postgres.abcdef", "name": "postgres", "password": PASSWORD},
            "passphrase": PASSPHRASE,
            "mail": {"to": "owner@example.com", "from": "noreply@pokefin.ca", "host": "smtp", "port": 465, "user": "resend",
                     "password": "re_right"},
            "environment": {"PATH": f"{self.bin}:/usr/bin:/bin"}, **changes}
        self.module.save(self.settings_file, settings)
        return settings

    def files(self):
        return sorted(path.name for path in self.dumps.iterdir() if path.name != ".lock")

    def made(self, *ages):
        for age in ages:
            (self.dumps / f"{NOW - age:%Y-%m-%d-%H%M}.tar.gz.gpg").write_text("")

    def read(self, name):
        path = self.home / name
        return path.read_text() if path.exists() else ""


@pytest.fixture
def computer(tmp_path, monkeypatch):
    umask, handlers = os.umask(0o022), {name: signal.getsignal(name) for name in (signal.SIGTERM, signal.SIGHUP)}
    yield Computer(tmp_path, monkeypatch)
    os.umask(umask)
    for name, handler in handlers.items():
        signal.signal(name, handler)
    subprocess.run([GPGCONF, "--kill", "all"], capture_output=True)  # the agent that gpg started for this home


def unpack(path):
    """As in restore/README.md, step 3."""
    opened = subprocess.run(["gpg", "--batch", "--pinentry-mode", "loopback", "--passphrase", PASSPHRASE, "-d", str(path)],
                            capture_output=True, check=True)
    (path.parent / "opened.tar.gz").write_bytes(opened.stdout)
    with tarfile.open(path.parent / "opened.tar.gz") as archive:
        return {member.name: archive.extractfile(member).read().decode() for member in archive if member.isfile()}


def runs(pid):
    """A process that has ended counts as gone, also when nobody has collected it yet."""
    try:
        return Path(f"/proc/{pid.strip()}/stat").read_text().rpartition(") ")[2][0] not in "ZX"
    except FileNotFoundError:
        return False


class TestOneBackup:
    def test_it_holds_the_four_files_and_only_the_encrypted_file_stays(self, computer, capsys):
        computer.set_up()
        assert computer.module.main(["--now"]) == 0
        [name] = computer.files()
        folder = name.removesuffix(".tar.gz.gpg")
        assert re.fullmatch(r"\d{4}-\d\d-\d\d-\d{4}", folder)
        assert unpack(computer.dumps / name) == {f"{folder}/{part}": text for part, text in DUMP.items()}
        assert stat.S_IMODE((computer.dumps / name).stat().st_mode) == 0o600
        out = capsys.readouterr()
        assert "40 products, 2 members" in out.out and out.err == ""

    def test_the_passwords_stay_out_of_command_lines_and_out_of_other_programs(self, computer):
        computer.set_up()
        computer.module.main(["--now"])
        arguments, environment = computer.read("arguments"), computer.read("environment")
        assert "--remote=postgresql://postgres.abcdef@pooler:5432/postgres" in arguments and "p@ss" not in arguments
        assert f"PGPASSWORD={PASSWORD}" in environment
        assert "sb_secret_scraper" not in environment and PASSPHRASE not in environment and "re_right" not in environment
        assert computer.read("connections") == "postgres.abcdef pooler 5432 require\n"

    @pytest.mark.parametrize("part, old, new, reason", [
        ("roles.sql", "RESET ALL;\n", "", "roles.sql ends in the middle"),
        ("schema.sql", "-- PostgreSQL database dump complete", "", "schema.sql ends in the middle"),
        ("schema.sql", '"public"."box_recipes"', '"public"."other"', "schema.sql does not have the table box_recipes"),
        ("data.sql", "\n\\.\n\nRESET ALL;\n", "\n", "data.sql ends in the middle"),
        ("data.sql", "\nRESET ALL;\n", "\n", "data.sql ends in the middle"),
        ("data.sql", '"public"."box_recipes"', '"public"."other"', "data.sql has no rows of public.box_recipes, and the database 0"),
        ("catalogue.txt", "rows: products 40", "rows: products 46", "data.sql has 40 rows of public.products, and the database 46"),
        ("catalogue.txt", "rows: products 40", "rows: products 0", "the database has no rows in public.products"),
        ("catalogue.txt", "rows: auth.users 2\n", "", "the database has no rows in auth.users"),
    ])
    def test_an_incomplete_dump_does_not_count(self, computer, capsys, part, old, new, reason):
        computer.set_up()
        path = computer.home / "dump" / part
        assert old in path.read_text()
        path.write_text(path.read_text().replace(old, new))
        assert computer.module.main(["--now"]) == 1
        assert computer.files() == []
        assert reason in capsys.readouterr().err

    def test_somebody_may_use_the_site_meanwhile(self, computer):
        computer.set_up()
        for count in ("45", "30"):
            path = computer.home / "dump/catalogue.txt"
            path.write_text(re.sub(r"rows: products \d+", f"rows: products {count}", path.read_text()))
            assert computer.module.main(["--now"]) == 0

    def test_a_file_that_does_not_open_does_not_count(self, computer, capsys, monkeypatch):
        computer.set_up()
        real = computer.module.gpg

        def another_passphrase(arguments, passphrase, environment):
            return real(arguments, "another one" if "--symmetric" in arguments else passphrase, environment)

        monkeypatch.setattr(computer.module, "gpg", another_passphrase)
        assert computer.module.main(["--now"]) == 1
        assert computer.files() == [] and "decryption failed" in capsys.readouterr().err

    @pytest.mark.parametrize("printed, reason", [
        ("Target: custom Postgres\npg_dumpall: error: connection failed: FATAL:  password authentication failed\n"
         "error running container: exit 1\nTry rerunning the command with --debug", "FATAL:  password authentication failed"),
        ("something else", "something else"), ("", "npx failed and did not say why")])
    def test_the_reason_reaches_cron_in_one_line_and_the_rest_is_in_the_log(self, computer, capsys, printed, reason):
        computer.set_up()
        (computer.home / "broken").write_text(printed)
        assert computer.module.main(["--now"]) == 1
        err = capsys.readouterr().err
        assert err.count("\n") == 1 and reason in err and "container" not in err
        assert printed in computer.read("pokefin/backup.log")

    def test_a_program_that_is_gone(self, computer, capsys):
        computer.set_up(environment={"PATH": "/nowhere"})
        assert computer.module.main(["--now"]) == 1
        assert "npx is not where it was at the setup. Run ./run_backup.sh --setup again" in capsys.readouterr().err

    def test_a_program_that_never_ends_is_stopped(self, computer):
        (computer.home / "hang").write_text("")
        with pytest.raises(computer.module.BackupError, match="still busy after 0.02 minutes"):
            computer.module.run(["npx"], {"PATH": f"{computer.bin}:/usr/bin:/bin"}, minutes=0.02)
        assert not runs(computer.read("hanging"))

    def test_what_it_started_is_stopped_too_even_when_it_does_not_want_to(self, computer, monkeypatch):
        """The first program ends at once, and the one it started takes no notice."""
        monkeypatch.setattr(computer.module, "GRACE", 1)
        (computer.bin / "npx").write_text('#!/bin/bash\n(trap "" TERM; echo $BASHPID > "$HOME/stubborn"; while :; do sleep 0.1; done) &\nwait\n')
        with pytest.raises(computer.module.BackupError, match="still busy"):
            computer.module.run(["npx"], {"PATH": f"{computer.bin}:/usr/bin:/bin"}, minutes=0.02)
        assert not runs(computer.read("stubborn"))

    def busy(self, computer, before=lambda: None):
        """A run in the middle of its work."""
        computer.set_up()
        (computer.home / "hang").write_text("")
        run = subprocess.Popen([str(computer.repo / "run_backup.sh"), "--now"], preexec_fn=before)
        for _ in range(200):
            if computer.read("hanging").strip():
                break
            time.sleep(0.05)
        time.sleep(0.5)  # until Popen() has returned over there
        assert len(computer.files()) == 1  # the folder it works in
        return run

    def ended(self, computer, run):
        assert run.wait(20) == 143
        assert computer.files() == [] and not computer.alarm.exists()
        assert not runs(computer.read("hanging"))

    @pytest.mark.parametrize("signals", [[signal.SIGTERM], [signal.SIGHUP], [signal.SIGTERM, signal.SIGHUP]])
    def test_a_shutdown_or_a_closed_window_leaves_nothing_unencrypted(self, computer, signals):
        run = self.busy(computer)
        for name in signals:
            run.send_signal(name)
        self.ended(computer, run)

    def test_with_nohup_it_goes_on_when_the_window_is_closed(self, computer):
        run = self.busy(computer, before=lambda: signal.signal(signal.SIGHUP, signal.SIG_IGN))
        run.send_signal(signal.SIGHUP)
        with pytest.raises(subprocess.TimeoutExpired):
            run.wait(0.5)
        run.terminate()
        self.ended(computer, run)


class TestEveryDay:
    @pytest.mark.parametrize("ages, due", [
        ([], True),
        ([timedelta(hours=6)], False),
        ([timedelta(hours=7)], True),  # by hand, late last evening
        ([timedelta(days=1) - timedelta(minutes=2)], True),  # yesterday cron was a little late
        ([timedelta(days=30), timedelta(minutes=1)], False),
    ])
    def test_a_backup_is_made_when_there_is_none_of_today(self, computer, ages, due):
        computer.set_up()
        computer.made(*ages)
        assert computer.module.main([]) == 0
        assert len(computer.files()) == len(ages) + due

    def test_one_made_by_hand_counts(self, computer, capsys):
        computer.set_up()
        (computer.dumps / f"{NOW:%Y-%m-%d}.tar.gz.gpg").write_text("")
        assert computer.module.main([]) == 0
        assert f"Today's backup is there: {NOW:%Y-%m-%d}.tar.gz.gpg" in capsys.readouterr().out
        assert computer.read("arguments") == ""

    def test_now_makes_one_next_to_the_one_made_by_hand_today(self, computer):
        computer.set_up()
        by_hand = computer.dumps / f"{NOW:%Y-%m-%d}.tar.gz.gpg"
        by_hand.write_text("made by hand")
        assert computer.module.main(["--now"]) == 0
        assert len(computer.files()) == 2 and by_hand.read_text() == "made by hand"

    def test_two_in_the_same_minute_both_stay(self, computer):
        settings = computer.set_up()
        first, _ = computer.module.make_backup(settings, NOW)
        before = first.read_bytes()
        second, _ = computer.module.make_backup(settings, NOW)
        assert first != second and first.read_bytes() == before
        assert computer.files() == sorted([first.name, second.name]) and len(computer.module.backups()) == 2

    @pytest.mark.parametrize("line, said", [
        ("", True), ("40 6 * * * {}/run_backup.sh >/dev/null\n", False), ("0 9 * * 1 {}/run_backup.sh\n", False),
        ("# 40 6 * * * {}/run_backup.sh >/dev/null\n", True), ("40 6 * * * /old/pokefin/run_backup.sh >/dev/null\n", True)])
    def test_in_a_terminal_it_says_when_cron_has_no_line(self, computer, monkeypatch, capsys, line, said):
        computer.set_up()
        computer.made(timedelta(hours=1))
        (computer.home / "crontab").write_text(line.format(computer.repo))
        for terminal in (True, False):
            monkeypatch.setattr(sys.stdin, "isatty", lambda: terminal)
            assert computer.module.main([]) == 0
            assert ("cron has no line that starts it" in capsys.readouterr().out) is (said and terminal)

    def test_old_ones_go_and_other_files_stay(self, computer):
        computer.set_up()
        ages = [timedelta(days=n, minutes=1) for n in range(100)]
        computer.made(*ages)
        others = ["2020-01-01.tar.gz", "2020-01-01", "2020-13-45.tar.gz.gpg", "copy of 2020-01-01.tar.gz.gpg", "notes.gpg"]
        for name in [*others, "2020-01-01.tar.gz.gpg"]:
            (computer.dumps / name).write_text("")
        assert computer.module.main([]) == 0
        kept = [f"{NOW - age:%Y-%m-%d-%H%M}.tar.gz.gpg" for age in ages[:70]]
        assert computer.files() == sorted(others + kept)

    def test_the_newest_one_stays_when_no_new_ones_are_made(self, computer):
        computer.set_up()
        (computer.home / "broken").write_text("error")
        ages = [timedelta(days=n) for n in range(100, 106)]
        computer.made(*ages)
        assert computer.module.main([]) == 1
        assert computer.files() == [f"{NOW - ages[0]:%Y-%m-%d-%H%M}.tar.gz.gpg"]

    def test_the_privacy_page_promises_no_less(self, computer):
        page = (REPO_ROOT / "frontend/app/privacy/page.tsx").read_text(encoding="utf-8")
        days = int(re.search(r"Each backup is deleted within (\d+) days", page)[1])
        # The rest is for days on which the computer is off and deletes nothing.
        assert computer.module.KEEP + timedelta(days=14) <= timedelta(days=days)
        weeks = f"{computer.module.KEEP.days // 7} weeks"
        assert weeks in page and weeks in (REPO_ROOT / "restore/README.md").read_text(encoding="utf-8")

    def test_what_a_power_cut_left_is_deleted_also_when_nothing_is_due(self, computer):
        computer.set_up()
        computer.made(timedelta(hours=1))
        (computer.dumps / ".work-x/2026-12-28-0640").mkdir(parents=True)
        (computer.dumps / ".work-x/2026-12-28-0640/data.sql").write_text("members")
        assert computer.module.main([]) == 0
        assert len(computer.files()) == 1

    def test_only_one_at_a_time(self, computer, capsys):
        computer.set_up()
        with open(computer.dumps / ".lock", "w") as lock:
            computer.module.fcntl.flock(lock, computer.module.fcntl.LOCK_EX)
            assert computer.module.main(["--now"]) == 0
        assert "Another backup is being made" in capsys.readouterr().out and computer.files() == []

    def test_without_the_setup_it_says_so(self, computer, capsys):
        assert computer.module.main([]) == 1
        assert "Run ./run_backup.sh --setup" in capsys.readouterr().err


class TestTheOwnerHearsOfIt:
    def days(self, computer, *days):
        """How many emails each day brings on which it fails. On day 0 the newest backup is the one of the day before."""
        settings = computer.set_up()
        computer.made(timedelta(days=1))
        sent = []
        for day in days:
            before = len(computer.mails)
            computer.module.failed("the network is down", settings, NOW + timedelta(days=day))
            sent.append(len(computer.mails) - before)
        return sent

    def test_an_email_on_the_second_day_and_then_one_a_week(self, computer):
        assert self.days(computer, 0, 1, 2, 7, 8, 9, 15) == [0, 1, 0, 0, 1, 0, 1]
        to, subject, text, server = computer.mails[0]
        newest = f"{NOW - timedelta(days=1):%Y-%m-%d}"
        assert (to, subject) == ("owner@example.com", f"Pokéfin: no backup since {newest}")
        assert f"The newest good one is from {newest}, 2 days ago." in text
        assert "The reason: the network is down" in text and f"cd {computer.repo} && ./run_backup.sh --now" in text
        assert server == ("smtp", 465, "resend", "re_right")

    def test_it_counts_days_and_not_hours(self, computer):
        """The newest one was made in the afternoon, and cron fails on the next two mornings."""
        settings = computer.set_up()
        computer.made(timedelta(days=2) - timedelta(hours=10, minutes=23))
        computer.module.failed("the network is down", settings, NOW - timedelta(days=1))
        computer.module.failed("the network is down", settings, NOW)
        assert [", 2 days ago." in mail[2] for mail in computer.mails] == [True]

    def test_an_email_when_it_works_again_but_not_after_one_bad_day(self, computer):
        settings = computer.set_up()
        self.days(computer, 0)
        computer.module.worked(settings, "x.tar.gz.gpg", "40 products")
        assert computer.mails == []
        self.days(computer, 1)
        computer.module.worked(settings, "x.tar.gz.gpg", "40 products")
        assert [mail[1] for mail in computer.mails][1:] == ["Pokéfin: the backup works again"]
        assert not computer.alarm.exists()

    def test_the_good_news_is_kept_until_the_mail_server_takes_it(self, computer):
        settings = computer.set_up()
        self.days(computer, 1)
        settings["mail"]["password"] = "re_wrong"
        computer.module.worked(settings, "x.tar.gz.gpg", "40 products")
        settings["mail"]["password"] = "re_right"
        computer.module.worked(settings, "y.tar.gz.gpg", "40 products")
        assert [mail[1] for mail in computer.mails][1:] == ["Pokéfin: the backup works again"]
        assert not computer.alarm.exists()

    def test_it_goes_to_resend_through_port_465(self, computer):
        import send_weekly_email
        with patch.object(send_weekly_email.smtplib, "SMTP_SSL") as smtp:
            server = smtp.return_value.__enter__.return_value
            send_weekly_email.deliver("message", "smtp.resend.com", 465, "resend", "re_right")
        assert smtp.call_args.args == ("smtp.resend.com", 465)
        server.login.assert_called_once_with("resend", "re_right")
        server.send_message.assert_called_once_with("message")

    def test_the_day_after_the_computer_was_off_for_weeks(self, computer):
        settings = computer.set_up()
        computer.made(timedelta(days=30))
        computer.module.failed("the network is down", settings, NOW)
        assert len(computer.mails) == 1

    def test_a_failure_by_hand_soon_after_a_good_backup_is_not_worth_an_email(self, computer):
        settings = computer.set_up()
        computer.made(timedelta(hours=3))
        for minutes in (0, 5):
            computer.module.failed("the network is down", settings, NOW + timedelta(minutes=minutes))
        assert computer.mails == [] and not computer.alarm.exists()

    def test_a_full_disk(self, computer, monkeypatch):
        """Nothing can be written or printed. An empty file still fits."""
        def full(*_):
            raise OSError(28, "No space left on device")

        class Full:
            write = flush = full

        settings = computer.set_up()
        monkeypatch.setattr(computer, "set_up", lambda: settings)
        monkeypatch.setattr(computer.module, "save", full)
        monkeypatch.setattr(computer.module, "LOG", Path("/dev/full"))
        monkeypatch.setattr(sys, "stderr", Full())  # cron keeps what a job prints in /tmp
        assert self.days(computer, 0, 1, 2, 3) == [0, 1, 0, 0]
        computer.alarm.unlink()
        monkeypatch.setattr(Path, "touch", full)  # not even that: better too many emails than none
        assert self.days(computer, 1, 2) == [1, 1]

    def test_a_folder_that_cannot_be_used(self, computer, capsys):
        """The errors before the first program starts count too."""
        computer.set_up()
        (computer.dumps / ".lock").mkdir()
        assert computer.module.main([]) == 1
        assert [mail[1] for mail in computer.mails] == ["Pokéfin: there is no backup"]
        assert "IsADirectoryError" in capsys.readouterr().err

    def test_an_email_that_could_not_be_sent_is_tried_again_the_next_day(self, computer, capsys):
        settings = computer.set_up()
        computer.made(timedelta(days=2))
        settings["mail"]["password"] = "re_wrong"
        computer.module.failed("the network is down", settings, NOW)
        assert "The email to the owner could not be sent" in capsys.readouterr().err
        settings["mail"]["password"] = "re_right"
        computer.module.failed("the network is down", settings, NOW + timedelta(days=1))
        assert len(computer.mails) == 1

    def test_a_year_of_days(self, computer, monkeypatch):
        """The computer is off for two weeks from day 70 on, and nothing works for three from day 140 on."""
        computer.set_up()

        def quick(settings, now):
            if 140 <= day < 161 or day == 200:
                raise computer.module.BackupError("the network is down")
            path = computer.dumps / f"{now:%Y-%m-%d-%H%M}.tar.gz.gpg"
            path.write_text("")
            made.append(day)
            return path, "40 products"

        monkeypatch.setattr(computer.module, "make_backup", quick)
        made, most, oldest, told = [], 0, timedelta(0), []
        for day in range(365):
            if 70 <= day < 84:
                continue
            Clock.moment = NOW + timedelta(days=day, minutes=day % 4)  # cron and the CLI are not that punctual
            before = len(computer.mails)
            computer.module.main([])
            told += [(day, mail[1].split(" ")[1]) for mail in computer.mails[before:]]
            ages = [Clock.moment - age for age, _ in computer.module.backups()]
            most, oldest = max(most, len(ages)), max(oldest, *ages)
        assert made == [*range(0, 70), *range(84, 140), *range(161, 200), *range(201, 365)]
        assert most == 71 and oldest <= timedelta(days=90)
        assert told == [(141, "no"), (148, "no"), (155, "no"), (161, "the")]  # "no backup since", "the backup works again"

    def test_without_an_address_it_only_logs(self, computer):
        computer.module.failed("the network is down", computer.set_up(mail=None), NOW)
        assert "the network is down" in computer.read("pokefin/backup.log") and not computer.alarm.exists()

    def test_a_mistake_in_the_program_is_reported_too(self, computer, capsys, monkeypatch):
        computer.set_up()
        monkeypatch.setattr(computer.module, "check", lambda folder: {}["rows"])
        assert computer.module.main([]) == 1
        assert "No backup: KeyError: 'rows'" in capsys.readouterr().err
        assert "Traceback" in computer.read("pokefin/backup.log") and len(computer.mails) == 1


class TestSetup:
    POOLER = "aws-0-us-east-2.pooler.supabase.com"

    def answer(self, computer, monkeypatch, *answers):
        """Types the answers. The first backup runs as its own program, with cron's environment."""
        answers = list(answers)

        def type_it(prompt):
            answer = answers.pop(0)
            return answer() if callable(answer) else answer

        monkeypatch.setattr(computer.module.getpass, "getpass", type_it)
        monkeypatch.setattr("builtins.input", lambda prompt: answers.pop(0))
        code = computer.module.main(["--setup"])
        assert answers == []
        return code

    def test_it_ends_with_a_backup_and_a_line_for_cron(self, computer, monkeypatch, capfd):
        (computer.home / "crontab").write_text("MAILTO=me\n0 */4 * * * run_scraper.sh")  # no line break at the end
        code = self.answer(computer, monkeypatch, PASSWORD, PASSPHRASE, PASSPHRASE, "owner@example.com", "re_right")
        assert code == 0, capfd.readouterr()
        [name] = computer.files()
        assert len(unpack(computer.dumps / name)) == 4
        line = f"40 6 * * * {computer.repo}/run_backup.sh >/dev/null\n"
        assert computer.read("crontab") == "MAILTO=me\n0 */4 * * * run_scraper.sh\n" + line
        # Already before the backup: a window that is closed meanwhile ends the setup.
        assert computer.read("crontab-then") == computer.read("crontab")
        assert stat.S_IMODE(computer.settings_file.stat().st_mode) == 0o600
        assert computer.read("connections").startswith(f"postgres.abcdef {self.POOLER} 5432 require\n")
        [(to, subject, _, server)] = computer.mails
        assert to == "owner@example.com" and "test" in subject and server == ("smtp.resend.com", 465, "resend", "re_right")
        said = "".join(capfd.readouterr())
        assert PASSWORD not in said and PASSPHRASE not in said and "re_right" not in said

        # The second time Enter keeps every answer, and cron gets no second line.
        (computer.home / "crontab").write_text(line.replace("40 6", "5 9"))
        assert self.answer(computer, monkeypatch, "", "", "", "") == 0
        assert computer.read("crontab") == line.replace("40 6", "5 9")

        # A line that is switched off, or belongs to a folder that was moved, does not count.
        (computer.home / "crontab").write_text(f"# {line}40 6 * * * /old/pokefin/run_backup.sh\n")
        assert self.answer(computer, monkeypatch, "", "", "", "") == 0
        assert computer.read("crontab") == f"# {line}40 6 * * * /old/pokefin/run_backup.sh\n{line}"

    @pytest.mark.parametrize("typed", [
        ["", "wrong", PASSWORD + " "],
        ["postgresql://postgres.new:p%40ss%20w%2F%25rd%24x@aws-1-ca-central-1.pooler.supabase.com:5432/postgres"],
        ["postgresql://postgres.new:[YOUR-PASSWORD]@aws-1-ca-central-1.pooler.supabase.com:5432/postgres", PASSWORD],
    ])
    def test_ways_to_give_the_database_password(self, computer, monkeypatch, typed):
        assert self.answer(computer, monkeypatch, *typed, PASSPHRASE, PASSPHRASE, "no") == 0
        database = json.loads(computer.settings_file.read_text())["database"]
        assert database["password"] == PASSWORD
        assert (database["user"], database["host"]) == (
            ("postgres.new", "aws-1-ca-central-1.pooler.supabase.com") if "new" in typed[0] else ("postgres.abcdef", self.POOLER))

    def test_a_new_project_does_not_get_the_old_password(self, computer, monkeypatch):
        computer.set_up(mail=None)
        monkeypatch.setenv("SUPABASE_URL", "https://newone.supabase.co")
        assert self.answer(computer, monkeypatch, "", PASSWORD, "", "no") == 0
        assert json.loads(computer.settings_file.read_text())["database"]["user"] == "postgres.newone"

    def test_without_the_scrapers_settings_it_asks_for_the_whole_string(self, computer, monkeypatch, capsys):
        monkeypatch.delenv("SUPABASE_URL")
        monkeypatch.setitem(sys.modules, "secretsFile", None)
        string = "postgresql://postgres.abcdef:[YOUR-PASSWORD]@pooler:5432/postgres"
        assert self.answer(computer, monkeypatch, PASSWORD, string, PASSWORD, PASSPHRASE, PASSPHRASE, "no") == 0
        assert "That is not a connection string" in capsys.readouterr().out

    def test_the_passphrase_has_to_open_the_backup_that_is_there(self, computer, monkeypatch, capsys):
        computer.set_up(mail=None)
        assert computer.module.main(["--now"]) == 0
        computer.settings_file.unlink()
        assert self.answer(computer, monkeypatch, PASSWORD, "a typing mistake in it", PASSPHRASE + " ", "no") == 0
        assert "It does not open" in capsys.readouterr().out
        assert json.loads(computer.settings_file.read_text())["passphrase"] == PASSPHRASE

    def test_a_lost_passphrase(self, computer, monkeypatch, capsys):
        (computer.dumps / "2026-12-28.tar.gz.gpg").write_text("nobody can open this")

        def delete_it_and_choose_a_new_one():
            (computer.dumps / "2026-12-28.tar.gz.gpg").unlink()
            return PASSPHRASE

        assert self.answer(computer, monkeypatch, PASSWORD, "lost", delete_it_and_choose_a_new_one, PASSPHRASE, PASSPHRASE, "no") == 0
        assert "delete it, and choose a new passphrase here" in capsys.readouterr().out
        assert json.loads(computer.settings_file.read_text())["passphrase"] == PASSPHRASE

    def test_a_new_passphrase_is_long_and_typed_twice(self, computer, monkeypatch, capsys):
        assert self.answer(computer, monkeypatch, PASSWORD, "short", PASSPHRASE, PASSPHRASE + "x", PASSPHRASE, PASSPHRASE, "no") == 0
        said = capsys.readouterr().out
        assert "Too short" in said and "These two are not the same" in said

    def test_a_blank_that_was_pasted_with_a_new_passphrase_is_not_part_of_it(self, computer, monkeypatch):
        assert self.answer(computer, monkeypatch, PASSWORD, PASSPHRASE + " ", PASSPHRASE + " ", "no") == 0
        assert json.loads(computer.settings_file.read_text())["passphrase"] == PASSPHRASE

    def test_only_a_clear_no_switches_the_emails_off(self, computer, monkeypatch, capsys):
        """Enter comes easily once too often, after a passphrase that nobody sees."""
        assert self.answer(computer, monkeypatch, PASSWORD, PASSPHRASE, PASSPHRASE, "", "owner@", "owner@example.com", "re_right") == 0
        assert capsys.readouterr().out.count("That is not an email address") == 2
        assert json.loads(computer.settings_file.read_text())["mail"]["to"] == "owner@example.com"
        assert self.answer(computer, monkeypatch, "", "", "No") == 0
        assert json.loads(computer.settings_file.read_text())["mail"] is None

    @pytest.mark.parametrize("sent, advice", [
        ("FATAL:  password authentication failed for user", "wait a minute"),
        ("FATAL:  Circuit breaker open: too many failed attempts", "for two minutes"),
        ("FATAL:  (ECIRCUITBREAKER) too many authentication failures", "for two minutes"),
        ("FATAL:  Tenant or user not found", "press \"Connect\"")])
    def test_the_advice_fits_the_refusal(self, computer, monkeypatch, capsys, sent, advice):
        real = (computer.bin / "psql").read_text()
        (computer.bin / "psql").write_text(f"#!/bin/bash\necho 'psql: error: {sent}' >&2; exit 2\n")

        def the_password_after_it_works_again():
            (computer.bin / "psql").write_text(real)
            return PASSWORD

        assert self.answer(computer, monkeypatch, "x", the_password_after_it_works_again, PASSPHRASE, PASSPHRASE, "no") == 0
        said = capsys.readouterr().out
        assert sent in said and advice in said
        assert sum(words in said for words in ("wait a minute", "for two minutes", "press \"Connect\"")) == 1

    def test_a_key_that_does_not_work_is_asked_for_again(self, computer, monkeypatch, capsys):
        assert self.answer(computer, monkeypatch, PASSWORD, PASSPHRASE, PASSPHRASE, "a@example.com", "re_wrong",
                           "b@example.com", "re_right") == 0
        assert "API key is invalid" in capsys.readouterr().out
        assert json.loads(computer.settings_file.read_text())["mail"]["to"] == "b@example.com"

    def test_the_email_server_of_the_weekly_report_is_used(self, computer, monkeypatch):
        for name, value in {"SMTP_HOST": "smtp-relay.brevo.com", "SMTP_USER": "me", "SMTP_PASS": "key",
                            "REPORT_EMAIL_FROM": "weekly@example.com"}.items():
            monkeypatch.setenv(name, value)
        assert self.answer(computer, monkeypatch, PASSWORD, PASSPHRASE, PASSPHRASE, "a@example.com") == 0
        assert computer.mails[0][3] == ("smtp-relay.brevo.com", 587, "me", "key")

    def test_when_the_first_backup_fails_cron_tries_again(self, computer, monkeypatch, capsys):
        (computer.home / "broken").write_text("error: no network")
        assert self.answer(computer, monkeypatch, PASSWORD, PASSPHRASE, PASSPHRASE, "no") == 1
        said = capsys.readouterr().out
        assert "That did not work" in said and "Done" not in said
        assert "run_backup.sh" in computer.read("crontab") and computer.settings_file.exists()

    def test_a_crontab_that_cannot_be_read_is_left_alone(self, computer, monkeypatch, capsys):
        (computer.bin / "crontab").write_text('#!/bin/bash\n[ "$1" = -l ] || : > "$HOME/overwritten"\necho "not allowed" >&2; exit 1\n')
        assert self.answer(computer, monkeypatch, PASSWORD, PASSPHRASE, PASSPHRASE, "no") == 1
        assert not (computer.home / "overwritten").exists() and len(computer.files()) == 1
        said = capsys.readouterr().out
        assert f"40 6 * * * {computer.repo}/run_backup.sh >/dev/null" in said and "Done" not in said

    def test_ctrl_d_ends_it_like_ctrl_c(self, computer):
        done = subprocess.run([str(computer.repo / "run_backup.sh"), "--setup"], stdin=subprocess.DEVNULL,
                              start_new_session=True, capture_output=True, text=True, timeout=30)  # without a terminal
        assert done.returncode == 130 and done.stdout.endswith("\nStopped.\n") and "Traceback" not in done.stderr
        assert not computer.settings_file.exists()

    def test_a_missing_program_is_named_before_any_question(self, computer, monkeypatch, capsys):
        (computer.bin / "docker").unlink()
        monkeypatch.setenv("PATH", str(computer.bin))
        assert self.answer(computer, monkeypatch) == 1
        assert "docker is not installed" in capsys.readouterr().err


class TestTheWrapper:
    def run(self, computer, *arguments):
        (computer.repo / "venv/bin").mkdir(parents=True)
        python = computer.repo / "venv/bin/python"
        python.write_text('#!/bin/bash\necho "$(basename "$1") ${*:2} <$SUPABASE_URL>"; exit 3\n')
        python.chmod(0o755)
        (computer.home / ".config/pokefin").mkdir(parents=True)
        (computer.home / ".config/pokefin/env").write_text("SUPABASE_URL=https://abcdef.supabase.co\n")
        return subprocess.run([str(computer.repo / "run_backup.sh"), *arguments], capture_output=True, text=True, cwd="/",
                              env={"HOME": str(computer.home), "PATH": "/usr/bin:/bin"})

    def test_only_the_setup_gets_the_scrapers_settings(self, computer):
        done = self.run(computer, "--setup")
        assert (done.returncode, done.stdout, done.stderr) == (3, "backup_database.py --setup <https://abcdef.supabase.co>\n", "")

    def test_the_daily_run_does_not(self, computer):
        assert self.run(computer).stdout == "backup_database.py  <>\n"
