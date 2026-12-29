#!/usr/bin/env python3
"""
The daily backup of the database, made on the computer that runs the scraper.

    ./run_backup.sh --setup    once: asks for the passwords, makes the first backup
                               and adds the line to cron
    ./run_backup.sh            what cron runs every day: makes a backup when there
                               is none of today (UTC) yet
    ./run_backup.sh --now      makes one at once, for example before a migration

After two failed days the owner gets an email. While the computer is off, nothing runs
and nobody is told.

A backup is one file in ~/pokefin-dumps, such as 2026-12-28-0640.tar.gz.gpg, with the
four files that restore/README.md starts from. Before it counts, the rows in it are
compared with the database, and the finished file is opened with the passphrase and
compared with what went in.

Needs Node.js, Docker, psql and gpg, and nothing from requirements.txt.
"""

from __future__ import annotations

import argparse
import contextlib
import fcntl
import getpass
import hashlib
import io
import json
import os
import re
import shlex
import shutil
import signal
import smtplib
import socket
import subprocess
import sys
import tarfile
import tempfile
import time
import traceback
from datetime import datetime, timedelta, timezone
from email.message import EmailMessage
from pathlib import Path
from urllib.parse import quote, unquote, urlsplit

from secrets_loader import load_supabase_credentials
from send_weekly_email import deliver

REPO = Path(__file__).resolve().parent
LOG = REPO / "backup.log"
DUMPS = Path.home() / "pokefin-dumps"
SETTINGS = Path.home() / ".config/pokefin/backup.json"
ALARM = Path.home() / ".config/pokefin/backup-alarm"  # an empty file, as old as the last email about a failure

# One exact version, because every version brings its own Docker image of 3 GB.
# "supabase@3" would fetch a new one every few weeks, and none would ever go. Take a
# newer one when the backup fails with "server version mismatch": then Supabase has
# moved the database to the next major version of Postgres.
CLI = "supabase@3.8.0"
PARTS = {
    "roles.sql": ["--role-only"],
    "schema.sql": ["--keep-comments"],
    "data.sql": ["--data-only", "--use-copy"],
}
POOLER = "aws-0-us-east-2.pooler.supabase.com"

REMIND = timedelta(days=6, hours=12)  # the next email a week after the last, although cron is not punctual
KEEP = timedelta(weeks=10)  # /privacy promises 90 days, and the computer may be off for a while
CRON_TIME = "40 6 * * *"  # between two runs of the scraper
COMMAND = shlex.quote(str(REPO / "run_backup.sh"))
GRACE = 10  # seconds in which a program that is stopped can tidy up

RESEND = {"host": "smtp.resend.com", "port": 465, "user": "resend", "from": "Pokéfin <noreply@pokefin.ca>"}


class BackupError(Exception):
    """Why there is no backup, in words for the owner."""


def write_log(text: str) -> None:
    with contextlib.suppress(OSError), open(LOG, "a", encoding="utf-8") as log:
        log.write(text.rstrip() + "\n")


def say(message: str, error: bool = False) -> None:
    """To the terminal and backup.log. An error also goes to stderr, which cron mails."""
    line = f"{datetime.now():%Y-%m-%d %H:%M:%S} - {'ERROR: ' if error else ''}{message}"
    write_log(line)
    # Printing fails too when the disk is full, because cron collects what a job prints in /tmp.
    with contextlib.suppress(OSError):
        print(line, flush=True)
    with contextlib.suppress(OSError):
        if error:
            print(f"Pokefin backup: {message} (log: {LOG})", file=sys.stderr, flush=True)


# --------------------------------------------------------------------------- #
# Other programs
# --------------------------------------------------------------------------- #

def find_programs() -> dict[str, str]:
    """
    What the other programs need from this terminal's environment. cron has a much
    shorter PATH, without a Node.js that nvm installed, for example.
    """
    folders = []
    for name in ("node", "npx", "docker", "psql", "gpg", "crontab"):
        found = shutil.which(name)
        if not found:
            raise BackupError(f"{name} is not installed (restore/README.md, \"Before the bad day\", says what you need)")
        if name == "node":  # some version managers put a link into a folder that is gone after a restart
            folders.append(os.path.dirname(os.path.realpath(found)))
        folders.append(os.path.dirname(found))
    docker = {name: value for name, value in os.environ.items() if name in ("DOCKER_HOST", "DOCKER_CONTEXT", "DOCKER_CONFIG")}
    return {"PATH": os.pathsep.join(dict.fromkeys([*folders, "/usr/local/bin", "/usr/bin", "/bin"])), **docker}


def reason_in(output: str) -> str:
    """
    What went wrong, out of everything that a program printed. The first line about it
    has the cause. The last ones only say that something failed.
    """
    lines = [line.strip() for line in output.splitlines() if line.strip()]
    errors = [line for line in lines if re.search(r"error|fatal|denied|cannot|refused|failed", line, re.IGNORECASE)]
    return (errors or lines or [""])[0][:600]


def stop(process: subprocess.Popen) -> None:
    """Ends a program and what it started itself: npx starts Node.js, which starts the dump."""
    for name in (signal.SIGTERM, signal.SIGKILL):
        with contextlib.suppress(ProcessLookupError):  # until nobody is left
            os.killpg(process.pid, name)
            for _ in range(GRACE * 10):
                process.poll()
                os.killpg(process.pid, 0)
                time.sleep(0.1)


def run(command: list[str], environment: dict[str, str], minutes: float = 5, stdin: bytes = b"", cwd: Path | None = None) -> bytes:
    """What a program prints. It gets the environment it needs, and not the secrets in ours."""
    kept = {name: os.environ[name] for name in ("HOME", "USER", "LOGNAME", "LANG", "TMPDIR") if name in os.environ}
    try:
        process = subprocess.Popen(command, env=kept | environment, cwd=cwd, start_new_session=True,
                                   stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    except FileNotFoundError:
        raise BackupError(f"{command[0]} is not where it was at the setup. Run ./run_backup.sh --setup again") from None
    try:
        output, errors = process.communicate(stdin, timeout=minutes * 60)
    except subprocess.TimeoutExpired:
        stop(process)
        raise BackupError(f"{command[0]} was still busy after {minutes:g} minutes and was stopped") from None
    except BaseException:  # Ctrl-C, or see cut_off()
        stop(process)
        raise
    if process.returncode:
        printed = (errors or output).decode(errors="replace")
        write_log(printed)
        raise BackupError(reason_in(printed) or f"{command[0]} failed and did not say why")
    return output


def psql(arguments: list[str], database: dict, environment: dict[str, str]) -> bytes:
    return run(["psql", "-XAt", "-v", "ON_ERROR_STOP=1", *arguments], environment | {
        "PGHOST": database["host"], "PGPORT": str(database["port"]), "PGUSER": database["user"],
        "PGPASSWORD": database["password"], "PGDATABASE": database["name"],
        "PGSSLMODE": "require", "PGCONNECT_TIMEOUT": "20", "PGCLIENTENCODING": "UTF8"})


def gpg(arguments: list[str], passphrase: str, environment: dict[str, str]) -> bytes:
    # Without the cache, so that a file is really opened with this passphrase.
    return run(["gpg", "--batch", "--yes", "--quiet", "--no-symkey-cache", "--pinentry-mode", "loopback",
                "--passphrase-fd", "0", *arguments], environment, stdin=passphrase.encode())


# --------------------------------------------------------------------------- #
# One backup
# --------------------------------------------------------------------------- #

def rows_in(data: Path) -> dict[str, int]:
    """How many rows data.sql has of each table."""
    rows: dict[str, int] = {}
    table, last = None, b""
    with open(data, "rb") as lines:
        for line in lines:
            if table:
                if line == b"\\.\n":
                    table = None
                else:
                    rows[table] += 1
            elif start := re.match(rb'COPY "([^"]+)"\."([^"]+)" ', line):
                table = b".".join(start.groups()).decode()
                rows[table] = 0
            elif line.strip():
                last = line.strip()
    if table or last != b"RESET ALL;":
        raise BackupError("data.sql ends in the middle")
    return rows


def check(folder: Path) -> str:
    """Raises a BackupError if something is missing in the four files. Says what is in them."""
    schema = (folder / "schema.sql").read_text(encoding="utf-8")
    if not (folder / "roles.sql").read_bytes().endswith(b"RESET ALL;\n"):
        raise BackupError("roles.sql ends in the middle")
    if "PostgreSQL database dump complete" not in schema[-200:]:
        raise BackupError("schema.sql ends in the middle")

    dumped = rows_in(folder / "data.sql")
    live = {(table if "." in table else f"public.{table}").replace('"', ""): int(count) for table, count in
            re.findall(r"^rows: (\S+) (\d+)$", (folder / "catalogue.txt").read_text(encoding="utf-8"), re.MULTILINE)}
    for table in ("public.products", "auth.users"):
        if not live.get(table):
            raise BackupError(f"the database has no rows in {table}, so this is not Pokéfin's or its data is gone")
    for table, count in live.items():
        # Somebody may have used the site between the dump and the count.
        if table not in dumped or count - dumped[table] > max(5, count // 20):
            raise BackupError(f"data.sql has {dumped.get(table, 'no')} rows of {table}, and the database {count}")
        name = table.removeprefix("public.")
        if "." not in name and f'CREATE TABLE IF NOT EXISTS "public"."{name}"' not in schema:
            raise BackupError(f"schema.sql does not have the table {name}")
    return f"{dumped['public.products']} products, {dumped['auth.users']} members"


def make_backup(settings: dict, now: datetime) -> tuple[Path, str]:
    """The finished file, and what is in it."""
    environment, database, passphrase = settings["environment"], settings["database"], settings["passphrase"]
    while (DUMPS / f"{now:%Y-%m-%d-%H%M}.tar.gz.gpg").exists():
        now += timedelta(minutes=1)  # two in one minute, for example around a migration: both stay
    name = f"{now:%Y-%m-%d-%H%M}"
    work = Path(tempfile.mkdtemp(prefix=".work-", dir=DUMPS))
    try:
        folder = work / name
        folder.mkdir()
        say("Reading the database. This takes a few minutes.")
        address = f"postgresql://{quote(database['user'], safe='')}@{database['host']}:{database['port']}/{database['name']}"
        for part, options in PARTS.items():
            run(["npx", "--yes", CLI, "db", "dump", f"--remote={address}", *options, "--file", part],
                environment | {"PGPASSWORD": database["password"], "SUPABASE_TELEMETRY_DISABLED": "1"},
                minutes=30, cwd=folder)
        (folder / "catalogue.txt").write_bytes(psql(["-f", str(REPO / "restore/catalogue.sql")], database, environment))
        content = check(folder)

        packed, locked = work / "backup.tar.gz", work / "backup.tar.gz.gpg"
        with tarfile.open(packed, "w:gz") as archive:
            archive.add(folder, arcname=name)
        gpg(["--cipher-algo", "AES256", "--output", str(locked), "--symmetric", str(packed)], passphrase, environment)
        put_in = {}
        for path in folder.iterdir():
            with open(path, "rb") as file:
                put_in[path.name] = hashlib.file_digest(file, "sha256").digest()
        if open_backup(locked, passphrase, environment) != put_in:
            raise BackupError("the encrypted file does not hold what was put in")
        return locked.replace(DUMPS / f"{name}.tar.gz.gpg"), content
    finally:
        shutil.rmtree(work, ignore_errors=True)


def open_backup(path: Path, passphrase: str, environment: dict[str, str]) -> dict[str, bytes]:
    """The files in a backup and their checksums."""
    packed = gpg(["--decrypt", str(path)], passphrase, environment)
    with tarfile.open(fileobj=io.BytesIO(packed), mode="r:gz") as archive:
        return {os.path.basename(member.name): hashlib.file_digest(archive.extractfile(member), "sha256").digest()
                for member in archive if member.isfile()}


def backups() -> list[tuple[datetime, Path]]:
    """The finished backups, newest first. One without a time in its name was made by hand."""
    found = []
    for path in DUMPS.glob("*.tar.gz.gpg"):
        if match := re.fullmatch(r"(\d{4}-\d\d-\d\d)(?:-(\d{4}))?\.tar\.gz\.gpg", path.name):
            with contextlib.suppress(ValueError):
                made = datetime.strptime(f"{match[1]} {match[2] or '0000'}", "%Y-%m-%d %H%M")
                found.append((made.replace(tzinfo=timezone.utc), path))
    return sorted(found, reverse=True)


def tidy(now: datetime) -> None:
    """Deletes old backups, but never the newest one: then no others are being made."""
    for made, path in backups()[1:]:
        if now - made > KEEP:
            path.unlink()
            say(f"Deleted {path.name}, which is older than {KEEP.days // 7} weeks")


# --------------------------------------------------------------------------- #
# Telling the owner
# --------------------------------------------------------------------------- #

def send_mail(mail: dict, subject: str, text: str) -> None:
    message = EmailMessage()
    message["Subject"], message["From"], message["To"] = subject, mail["from"], mail["to"]
    message.set_content(text)
    deliver(message, mail["host"], mail["port"], mail["user"], mail["password"])


def tell(mail: dict | None, subject: str, text: str) -> bool:
    if not mail:
        return False
    try:
        send_mail(mail, subject, text)
    except (smtplib.SMTPException, OSError) as problem:
        say(f"The email to the owner could not be sent: {problem}", error=True)
        return False
    return True


def last_email() -> datetime | None:
    """When the owner was told that the backup fails. None when it works, or when nobody was told yet."""
    try:
        return datetime.fromtimestamp(ALARM.stat().st_mtime, timezone.utc)
    except OSError:
        return None


def failed(reason: str, settings: dict, now: datetime) -> None:
    """On the second failed day the owner gets an email, and then one a week."""
    say(f"No backup: {reason}", error=True)
    newest = next((made for made, _ in backups()), None)
    days = (now.date() - newest.date()).days if newest else None
    if newest and days < 2:  # there is one of yesterday, so this is the first bad day
        return
    mailed = last_email()
    if mailed and now - mailed < REMIND:
        return
    text = f"""The daily backup of the Pokéfin database does not work.
{f"The newest good one is from {newest:%Y-%m-%d}, {days} days ago." if newest else "There is no good one."}

The reason: {reason}

It is tried again every day. To try it yourself, on {socket.gethostname()}:

    cd {shlex.quote(str(REPO))} && ./run_backup.sh --now

If you have changed the database password, run ./run_backup.sh --setup instead.
You get the next email in a week, or when it works again.
"""
    if tell(settings.get("mail"), f"Pokéfin: no backup since {newest:%Y-%m-%d}" if newest else "Pokéfin: there is no backup", text):
        with contextlib.suppress(OSError):  # an empty file still fits on a full disk
            ALARM.touch()
            os.utime(ALARM, (now.timestamp(), now.timestamp()))


def worked(settings: dict, name: str, content: str) -> None:
    text = f"{name} was made just now, with {content}. There is nothing left for you to do.\n"
    if last_email() and (not settings.get("mail") or tell(settings["mail"], "Pokéfin: the backup works again", text)):
        ALARM.unlink(missing_ok=True)  # else the next backup says it


# --------------------------------------------------------------------------- #
# What cron runs
# --------------------------------------------------------------------------- #

def save(path: Path, content: dict) -> None:
    """Only the owner may read it (umask in main)."""
    path.parent.mkdir(parents=True, exist_ok=True)
    draft = path.with_name(path.name + ".new")
    draft.write_text(json.dumps(content, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    draft.replace(path)


def back_up(settings: dict, at_once: bool) -> int:
    now = datetime.now(timezone.utc)
    try:
        DUMPS.mkdir(exist_ok=True)
        with open(DUMPS / ".lock", "w") as lock:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                print("Another backup is being made right now.")
                return 0
            # Unencrypted files of a backup that was cut off, for example by a power cut.
            for leftover in DUMPS.glob(".work-*"):
                shutil.rmtree(leftover, ignore_errors=True)
            tidy(now)
            newest = next(iter(backups()), None)
            if newest and newest[0].date() >= now.date() and not at_once:
                print(f"Today's backup is there: {newest[1].name}. (--now makes another one.)")
            else:
                path, content = make_backup(settings, now)
                say(f"Backup {path.name}, {path.stat().st_size / 1e6:.1f} MB: {content}. Opened again and compared.")
                worked(settings, path.name, content)
    except Exception as problem:  # whatever it is, the owner has to hear of it
        if not isinstance(problem, BackupError):
            say(traceback.format_exc())
            problem = f"{type(problem).__name__}: {problem}"
        failed(str(problem), settings, now)
        return 1
    return 0


# --------------------------------------------------------------------------- #
# Setup
# --------------------------------------------------------------------------- #

def hidden(question: str, old: str | None = None) -> str:
    while True:
        typed = getpass.getpass(f"  {question}{' (Enter: as last time)' if old else ''}: ")
        if typed or old:
            return typed or old
        print("  Nothing was entered. You do not see anything while you type or paste.")


def ask_for_database(old: dict | None, environment: dict[str, str]) -> dict:
    print("\n1. The password of the database. It is not the one that you sign in with on pokefin.ca or in Supabase.\n"
          "   If you do not have it, set a new one in Supabase under Database, Settings: the site and the scraper\n"
          "   do not use it.")
    try:
        project = urlsplit(load_supabase_credentials()[0]).hostname.split(".")[0]
        database = {"host": POOLER, "port": 5432, "user": f"postgres.{project}", "name": "postgres"}
    except (RuntimeError, AttributeError):
        database = None
    last_time = None
    if old and (not database or database["user"] == old["user"]):  # else the scraper works for a new project now
        database, last_time = old, old["password"]
    question = "Password" if database else "Connection string of the session pooler"
    while True:
        typed = hidden(question, last_time).strip()
        if string := re.fullmatch(r"postgres(?:ql)?://([^:/]+):(.*)@([^@:/]+):(\d+)/(\w+)(?:\?.*)?", typed):
            user, password, host, port, name = string.groups()
            database = {"host": host, "port": int(port), "user": unquote(user), "name": name, "password": unquote(password)}
            question, last_time = "Password", None
            if password == "[YOUR-PASSWORD]":
                print("  And now the password.")
                continue
        elif database:
            database = database | {"password": typed}
        else:
            print("  That is not a connection string. It starts with postgresql://")
            continue
        try:
            counts = psql(["-c", "select (select count(*) from public.products) || ' products, ' ||"
                                 " (select count(*) from auth.users) || ' members'"], database, environment)
            print(f"  Connected: {counts.decode().strip()}.")
            return database
        except BackupError as problem:
            print(f"  {problem}")
            if "circuit" in str(problem).lower():  # "Circuit breaker open", or ECIRCUITBREAKER
                print("  After ten wrong passwords Supabase lets nobody in for two minutes. Wait, then try again.")
            elif "password authentication failed" in str(problem):
                print("  Supabase does not take this password. If you set it only just now, wait a minute and try\n"
                      "  it again.")
            else:
                print("  If this is another project now: in Supabase press \"Connect\", copy the string of the\n"
                      "  session pooler and paste it here as it is.")


def ask_for_passphrase(old: str | None, environment: dict[str, str]) -> str:
    newest = next((path for _, path in backups()), None)
    if newest:
        print(f"\n2. The passphrase of your backups, the one that opens {newest.name}.")
    else:
        print("\n2. A passphrase for the backups. Let your password manager make one and keep it there:\n"
              "   without it nobody can open them, not even you.")
    while True:
        typed = hidden("Passphrase", old)
        if not newest:
            passphrase = typed.strip()  # a blank that was pasted with it would be missing on the bad day
            if len(passphrase) < 16:
                print("  Too short. Take at least 16 characters.")
            elif typed != old and hidden("The same again").strip() != passphrase:
                print("  These two are not the same.")
            else:
                return passphrase
            continue
        if not newest.exists():  # deleted meanwhile, as it says below
            return ask_for_passphrase(None, environment)
        for passphrase in dict.fromkeys((typed, typed.strip())):
            with contextlib.suppress(BackupError):
                open_backup(newest, passphrase, environment)
                print(f"  It opens {newest.name}.")
                return passphrase
        print(f"  It does not open {newest.name}. Take the one you saved when you made that file. If it is\n"
              f"  lost, nobody can open the file any more: delete it, and choose a new passphrase here.")


def ask_for_mail(old: dict | None) -> dict | None:
    print("\n3. Where an email goes when the backup fails two days in a row.")
    server = RESEND
    if all(os.environ.get(name) for name in ("SMTP_HOST", "SMTP_USER", "SMTP_PASS", "REPORT_EMAIL_FROM")):
        server = {"host": os.environ["SMTP_HOST"], "port": int(os.environ.get("SMTP_PORT") or 587),
                  "user": os.environ["SMTP_USER"], "password": os.environ["SMTP_PASS"],
                  "from": os.environ["REPORT_EMAIL_FROM"]}
        print(f"   (Sent through {server['host']}, like the weekly report.)")
    last_time = old["to"] if old else ""
    while True:
        address = input(f"  Your email address ({f'Enter: {last_time}, ' if old else ''}or no): ").strip() or last_time
        if address.lower() == "no":
            print("  No emails. A failure is only in backup.log then.")
            return None
        if not re.fullmatch(r"[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+", address):
            print("  That is not an email address.")
            continue
        mail = {"to": address, **server}
        if "password" not in mail:
            mail["password"] = hidden("API key of Resend, starts with re_", (old or {}).get("password")).strip()
        try:
            send_mail(mail, "Pokéfin: test of the backup's email",
                      "This is a test. You get an email like this one when the daily backup of the\n"
                      "database has failed two days in a row, and one when it works again.\n")
            print(f"  A test email is on its way to {address}.")
            return mail
        except (smtplib.SMTPException, OSError, ValueError) as problem:
            print(f"  That did not work: {problem}")


def crontab() -> list[str] | None:
    """The lines that cron has for this user. None when it does not tell."""
    try:
        listed = subprocess.run(["crontab", "-l"], capture_output=True, text=True)
    except FileNotFoundError:
        return None
    if listed.returncode and "no crontab" not in listed.stderr:  # "no crontab for <user>": there is none yet
        return None
    return listed.stdout.splitlines()


def is_scheduled(lines: list[str] | None) -> bool:
    """At whatever time: the owner may have changed it. A line for another folder does not count."""
    return any(COMMAND in line and not line.lstrip().startswith("#") for line in lines or [])


def add_to_cron() -> bool:
    lines, line = crontab(), f"{CRON_TIME} {COMMAND} >/dev/null"
    if is_scheduled(lines):
        return True
    if lines is not None and subprocess.run(["crontab", "-"], input="\n".join([*lines, line, ""]), text=True).returncode == 0:
        return True
    print(f"\nThe line for cron could not be added. Run \"crontab -e\" and add it yourself:\n{line}")
    return False


def setup() -> int:
    try:
        environment = find_programs()
        run(["docker", "info"], environment, minutes=1)
    except BackupError as problem:
        print(f"{problem}", file=sys.stderr)
        return 1
    old = read_settings() or {}
    DUMPS.mkdir(exist_ok=True)
    print("The setup of the daily backup. You do not see passwords while you type or paste them.")
    save(SETTINGS, {
        "database": ask_for_database(old.get("database"), environment),
        "passphrase": ask_for_passphrase(old.get("passphrase"), environment),
        "mail": ask_for_mail(old.get("mail")),
        "environment": environment,
    })

    # Before the backup, because a window that is closed meanwhile ends the setup.
    scheduled = add_to_cron()
    print("\n4. The first backup, started the way cron does it.\n", flush=True)
    bare = {"HOME": str(Path.home()), "LOGNAME": getpass.getuser(), "SHELL": "/bin/sh", "PATH": "/usr/bin:/bin"}
    first = subprocess.Popen(["/bin/sh", "-c", f"{COMMAND} --now"], env=bare, stdin=subprocess.DEVNULL, start_new_session=True)
    try:
        first.wait()
    except KeyboardInterrupt:  # it has no terminal, so it did not see the Ctrl-C
        os.killpg(first.pid, signal.SIGTERM)
        first.wait()
        raise
    if first.returncode:
        print("\nThat did not work. When the cause is gone, run the setup again: it remembers your answers.")
        return 1
    if not scheduled:
        print("\nThe backup works. Only the line for cron is missing, see above.")
        return 1
    print(f"\nDone. cron makes a backup every day. They are in {DUMPS}, and each one is deleted\n"
          f"after {KEEP.days // 7} weeks.")
    return 0


def read_settings() -> dict | None:
    try:
        return json.loads(SETTINGS.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return None


def cut_off(*_) -> None:
    """The computer shuts down, or the window was closed. Ends like after an error, so that nothing unencrypted stays."""
    for name in (signal.SIGTERM, signal.SIGHUP):  # both come at a shutdown
        signal.signal(name, signal.SIG_IGN)
    sys.exit(143)


def main(argv: list[str]) -> int:
    for name in (signal.SIGTERM, signal.SIGHUP):
        if signal.getsignal(name) != signal.SIG_IGN:  # nohup
            signal.signal(name, cut_off)
    parser = argparse.ArgumentParser(prog="run_backup.sh", description="The daily backup of the database.")
    choice = parser.add_mutually_exclusive_group()
    choice.add_argument("--setup", action="store_true", help="ask for the passwords, make the first backup, add the line to cron")
    choice.add_argument("--now", action="store_true", help="make a backup even if there is one of today")
    chosen = parser.parse_args(argv)
    os.umask(0o077)
    if chosen.setup:
        return setup()
    settings = read_settings()
    if not settings:
        say("It is not set up yet. Run ./run_backup.sh --setup", error=True)
        return 1
    code = back_up(settings, at_once=chosen.now)
    if sys.stdin.isatty() and not is_scheduled(crontab()):
        print("But cron has no line that starts it every day. Run ./run_backup.sh --setup")
    return code


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1:]))
    except (KeyboardInterrupt, EOFError):  # Ctrl-C, Ctrl-D
        print("\nStopped.")
        sys.exit(130)
