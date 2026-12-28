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

import pytest

REPO_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO_ROOT))

PASSPHRASE = "five random words and more"
PASSWORD = "p@ss w/%rd$x"
NOW = datetime.now(timezone.utc)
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
    "npx": 'env >> "$HOME/environment"; echo "$*" >> "$HOME/arguments"\n'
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


class Computer:
    """A home with a checkout in it, set up or not."""

    def __init__(self, home, monkeypatch):
        self.home, self.repo, self.dumps = home, home / "pokefin", home / "pokefin-dumps"
        self.settings_file = home / ".config/pokefin/backup.json"
        self.state_file = home / ".config/pokefin/backup-state.json"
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
    umask, on_term = os.umask(0o022), signal.getsignal(signal.SIGTERM)
    yield Computer(tmp_path, monkeypatch)
    os.umask(umask)
    signal.signal(signal.SIGTERM, on_term)
    subprocess.run([GPGCONF, "--kill", "all"], capture_output=True)  # the agent that gpg started for this home


def unpack(path):
    """As in restore/README.md, step 3."""
    opened = subprocess.run(["gpg", "--batch", "--pinentry-mode", "loopback", "--passphrase", PASSPHRASE, "-d", str(path)],
                            capture_output=True, check=True)
    (path.parent / "opened.tar.gz").write_bytes(opened.stdout)
    with tarfile.open(path.parent / "opened.tar.gz") as archive:
        return {member.name: archive.extractfile(member).read().decode() for member in archive if member.isfile()}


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
        assert not Path(f"/proc/{computer.read('hanging').strip()}").exists()

    def test_a_shutdown_leaves_nothing_unencrypted(self, computer):
        computer.set_up()
        (computer.home / "hang").write_text("")
        run = subprocess.Popen([str(computer.repo / "run_backup.sh"), "--now"])
        for _ in range(200):
            if computer.read("hanging").strip():
                break
            time.sleep(0.05)
        assert len(computer.files()) == 1  # the folder it works in
        run.terminate()
        assert run.wait(20) == 143
        assert computer.files() == [] and not computer.state_file.exists()
        assert not Path(f"/proc/{computer.read('hanging').strip()}").exists()


class TestEveryDay:
    @pytest.mark.parametrize("ages, due", [
        ([], True),
        ([timedelta(days=6)], False),
        ([timedelta(days=7) - timedelta(minutes=5)], True),  # last week it took a few minutes
        ([timedelta(days=30), timedelta(days=1)], False),
    ])
    def test_a_backup_is_made_when_the_newest_is_a_week_old(self, computer, ages, due):
        computer.set_up()
        computer.made(*ages)
        assert computer.module.main([]) == 0
        assert len(computer.files()) == len(ages) + due

    def test_one_made_by_hand_counts(self, computer, capsys):
        computer.set_up()
        (computer.dumps / f"{NOW - timedelta(days=2):%Y-%m-%d}.tar.gz.gpg").write_text("")
        assert computer.module.main([]) == 0
        assert "is less than a week old" in capsys.readouterr().out and computer.read("arguments") == ""

    def test_old_ones_go_and_other_files_stay(self, computer):
        computer.set_up()
        weeks = [timedelta(weeks=n, minutes=1) for n in range(16)]
        computer.made(*weeks)
        others = ["2020-01-01.tar.gz", "2020-01-01", "2020-13-45.tar.gz.gpg", "copy of 2020-01-01.tar.gz.gpg", "notes.gpg"]
        for name in [*others, "2020-01-01.tar.gz.gpg"]:
            (computer.dumps / name).write_text("")
        assert computer.module.main([]) == 0
        kept = [f"{NOW - age:%Y-%m-%d-%H%M}.tar.gz.gpg" for age in weeks[:12]]
        assert computer.files() == sorted(others + kept)

    def test_the_last_four_stay_when_no_new_ones_are_made(self, computer):
        computer.set_up()
        (computer.home / "broken").write_text("error")
        ages = [timedelta(weeks=n) for n in range(20, 26)]
        computer.made(*ages)
        assert computer.module.main([]) == 1
        computer.module.tidy(NOW)
        assert computer.files() == sorted(f"{NOW - age:%Y-%m-%d-%H%M}.tar.gz.gpg" for age in ages[:4])

    def test_the_privacy_page_promises_no_less(self, computer):
        page = (REPO_ROOT / "frontend/app/privacy/page.tsx").read_text(encoding="utf-8")
        days = int(re.search(r"Each backup is deleted within (\d+) days", page)[1])
        # cron looks once a day.
        assert computer.module.KEEP + timedelta(days=1) <= timedelta(days=days)
        weeks = f"{computer.module.KEEP.days // 7} weeks"
        assert weeks in page and weeks in (REPO_ROOT / "restore/README.md").read_text(encoding="utf-8")

    def test_what_a_power_cut_left_is_deleted_also_when_nothing_is_due(self, computer):
        computer.set_up()
        computer.made(timedelta(days=1))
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
        """The emails of each day on which it fails."""
        settings = computer.set_up()
        sent = []
        for day in days:
            before = len(computer.mails)
            computer.module.failed("the disk is full", settings, NOW + timedelta(days=day))
            sent.append(len(computer.mails) - before)
        return sent

    def test_an_email_on_the_second_day_and_then_one_a_week(self, computer):
        computer.made(timedelta(days=8))
        assert self.days(computer, 0, 1, 2, 7, 8, 9, 15) == [0, 1, 0, 0, 1, 0, 1]
        to, subject, text, server = computer.mails[0]
        newest = f"{NOW - timedelta(days=8):%Y-%m-%d}"
        assert (to, subject) == ("owner@example.com", f"Pokéfin: no backup since {newest}")
        assert f"since {NOW:%Y-%m-%d}." in text and f"The newest good one is from {newest}." in text
        assert "The reason: the disk is full" in text and f"cd {computer.repo} && ./run_backup.sh --now" in text
        assert server == ("smtp", 465, "resend", "re_right")

    def test_an_email_when_it_works_again_but_not_after_one_bad_day(self, computer):
        settings = computer.set_up()
        self.days(computer, 0)
        computer.module.worked(settings, "x.tar.gz.gpg", "40 products")
        assert computer.mails == [] and not computer.state_file.exists()
        self.days(computer, 0, 1)
        computer.module.worked(settings, "x.tar.gz.gpg", "40 products")
        assert [mail[1] for mail in computer.mails][1:] == ["Pokéfin: the backup works again"]
        assert not computer.state_file.exists()

    def test_an_email_that_could_not_be_sent_is_tried_again_the_next_day(self, computer, capsys):
        settings = computer.set_up()
        settings["mail"]["password"] = "re_wrong"
        for day in (0, 1):
            computer.module.failed("the disk is full", settings, NOW + timedelta(days=day))
        assert "The email to the owner could not be sent" in capsys.readouterr().err
        settings["mail"]["password"] = "re_right"
        computer.module.failed("the disk is full", settings, NOW + timedelta(days=2))
        assert len(computer.mails) == 1

    def test_without_an_address_it_only_logs(self, computer):
        settings = computer.set_up(mail=None)
        for day in (0, 1):
            computer.module.failed("the disk is full", settings, NOW + timedelta(days=day))
        assert "the disk is full" in computer.read("pokefin/backup.log")

    def test_a_mistake_in_the_program_is_reported_too(self, computer, capsys, monkeypatch):
        computer.set_up()
        monkeypatch.setattr(computer.module, "check", lambda folder: {}["rows"])
        assert computer.module.main([]) == 1
        assert "No backup: KeyError: 'rows'" in capsys.readouterr().err
        assert "Traceback" in computer.read("pokefin/backup.log") and computer.state_file.exists()


class TestSetup:
    POOLER = "aws-0-us-east-2.pooler.supabase.com"

    def answer(self, computer, monkeypatch, *answers):
        """Types the answers. The first backup runs as its own program, with cron's environment."""
        answers = list(answers)
        monkeypatch.setattr(computer.module.getpass, "getpass", lambda prompt: answers.pop(0))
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
        assert stat.S_IMODE(computer.settings_file.stat().st_mode) == 0o600
        assert computer.read("connections").startswith(f"postgres.abcdef {self.POOLER} 5432 require\n")
        [(to, subject, _, server)] = computer.mails
        assert to == "owner@example.com" and "test" in subject and server == ("smtp.resend.com", 465, "resend", "re_right")
        said = "".join(capfd.readouterr())
        assert PASSWORD not in said and PASSPHRASE not in said and "re_right" not in said

        # The second time Enter keeps every answer, and cron gets no second line.
        assert self.answer(computer, monkeypatch, "", "", "", "") == 0
        assert computer.read("crontab").count("run_backup.sh") == 1

    @pytest.mark.parametrize("typed", [
        ["", "wrong", PASSWORD],
        ["postgresql://postgres.new:p%40ss%20w%2F%25rd%24x@aws-1-ca-central-1.pooler.supabase.com:5432/postgres"],
        ["postgresql://postgres.new:[YOUR-PASSWORD]@aws-1-ca-central-1.pooler.supabase.com:5432/postgres", PASSWORD],
    ])
    def test_ways_to_give_the_database_password(self, computer, monkeypatch, typed):
        assert self.answer(computer, monkeypatch, *typed, PASSPHRASE, PASSPHRASE, "") == 0
        database = json.loads(computer.settings_file.read_text())["database"]
        assert database["password"] == PASSWORD
        assert (database["user"], database["host"]) == (
            ("postgres.new", "aws-1-ca-central-1.pooler.supabase.com") if "new" in typed[0] else ("postgres.abcdef", self.POOLER))

    def test_a_new_project_does_not_get_the_old_password(self, computer, monkeypatch):
        computer.set_up(mail=None)
        monkeypatch.setenv("SUPABASE_URL", "https://newone.supabase.co")
        assert self.answer(computer, monkeypatch, "", PASSWORD, "", "") == 0
        assert json.loads(computer.settings_file.read_text())["database"]["user"] == "postgres.newone"

    def test_without_the_scrapers_settings_it_asks_for_the_whole_string(self, computer, monkeypatch, capsys):
        monkeypatch.delenv("SUPABASE_URL")
        monkeypatch.setitem(sys.modules, "secretsFile", None)
        string = "postgresql://postgres.abcdef:[YOUR-PASSWORD]@pooler:5432/postgres"
        assert self.answer(computer, monkeypatch, PASSWORD, string, PASSWORD, PASSPHRASE, PASSPHRASE, "") == 0
        assert "That is not a connection string" in capsys.readouterr().out

    def test_the_passphrase_has_to_open_the_backup_that_is_there(self, computer, monkeypatch, capsys):
        computer.set_up(mail=None)
        assert computer.module.main(["--now"]) == 0
        computer.settings_file.unlink()
        assert self.answer(computer, monkeypatch, PASSWORD, "a typing mistake in it", PASSPHRASE + " ", "") == 0
        assert "It does not open" in capsys.readouterr().out
        assert json.loads(computer.settings_file.read_text())["passphrase"] == PASSPHRASE

    def test_a_new_passphrase_is_long_and_typed_twice(self, computer, monkeypatch, capsys):
        assert self.answer(computer, monkeypatch, PASSWORD, "short", PASSPHRASE, PASSPHRASE + "x", PASSPHRASE, PASSPHRASE, "") == 0
        said = capsys.readouterr().out
        assert "Too short" in said and "These two are not the same" in said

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

    def test_when_the_first_backup_fails_cron_gets_no_line(self, computer, monkeypatch, capsys):
        (computer.home / "broken").write_text("error: no space")
        assert self.answer(computer, monkeypatch, PASSWORD, PASSPHRASE, PASSPHRASE, "") == 1
        assert computer.read("crontab") == "" and "nothing is scheduled yet" in capsys.readouterr().out

    def test_a_crontab_that_cannot_be_read_is_left_alone(self, computer, monkeypatch, capsys):
        (computer.bin / "crontab").write_text('#!/bin/bash\n[ "$1" = -l ] || : > "$HOME/overwritten"\necho "not allowed" >&2; exit 1\n')
        assert self.answer(computer, monkeypatch, PASSWORD, PASSPHRASE, PASSPHRASE, "") == 1
        assert not (computer.home / "overwritten").exists()
        assert f"40 6 * * * {computer.repo}/run_backup.sh >/dev/null" in capsys.readouterr().out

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
