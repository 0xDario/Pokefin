#!/usr/bin/env python3
"""
run_scraper.sh and run_weekly_report.sh, run for real in a temporary folder
with stand-ins for Python and `timeout`.

Run with: python -m pytest tests/test_shell_scripts.py -v
"""
import os
import shutil
import stat
import subprocess

import pytest

REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def script(path, body):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("#!/bin/bash\n" + body)
    path.chmod(path.stat().st_mode | stat.S_IXUSR)


class Host:
    """A checkout with only the wrapper scripts and a scripted Python."""

    def __init__(self, root, python):
        self.root, self.python = root, python
        for name in ("run_scraper.sh", "run_weekly_report.sh", "load_env.sh"):
            shutil.copy(os.path.join(REPO_ROOT, name), root / name)
        (root / "main.py").write_text("")
        script(root / "venv/bin/python", python)
        (root / "venv/bin/activate").write_text(
            f'OLD_PATH="$PATH"; PATH="{root}/venv/bin:$PATH"; deactivate() {{ PATH="$OLD_PATH"; }}\n')
        # A PATH of our own, so that a command can be left out.
        self.bin = root / "bin"
        self.bin.mkdir()
        for command in ("bash", "date", "tee", "dirname", "basename", "mkdir", "sed", "tail", "sleep", "flock", "true",
                        "timeout", "readlink", "wc"):
            os.symlink(shutil.which(command), self.bin / command)

    def settings(self, text):
        path = self.root / ".config/pokefin/env"
        path.parent.mkdir(parents=True)
        path.write_bytes(text.encode())

    def run(self, name):
        return subprocess.run(
            [str(self.root / name)], capture_output=True, text=True, timeout=60,
            env={"PATH": str(self.bin), "HOME": str(self.root)})


class TestRunScraper:
    def test_a_good_run(self, tmp_path):
        host = Host(tmp_path, 'echo "args: $*"')
        done = host.run("run_scraper.sh")
        assert done.returncode == 0, done.stdout + done.stderr
        assert "SCRAPER: args: main.py --run-now" in done.stdout and "completed successfully" in done.stdout
        assert done.stderr == ""  # what cron mails when its line ends in >/dev/null

    LOG = "2026-12-27 04:00:09 - {}"

    @pytest.mark.parametrize("lines, code, reason", [
        ([LOG.format("ERROR - update_prices finished with problems: no new price for 20 of 20 products"),
          LOG.format("ERROR -    Database update failed for product 7"),
          LOG.format("INFO - Site caches revalidated."),
          LOG.format("ERROR - Immediate run finished with errors, see the ERROR lines above.")], 1,
         "failed with exit code 1: update_prices finished with problems: no new price for 20 of 20 products"),
        ([LOG.format("INFO - Fetching"), "Traceback (most recent call last):", "RuntimeError: Missing credentials", ""], 1,
         "failed with exit code 1: RuntimeError: Missing credentials"),
        ([LOG.format("INFO - Fetching")], 1, "failed with exit code 1"),
        ([LOG.format("ERROR - an error the run got over"), LOG.format("INFO - Site caches revalidated.")], 143,
         "was stopped before it finished (exit code 143)"),
    ])
    def test_a_failed_run_gives_its_reason_in_one_line_on_stderr(self, tmp_path, lines, code, reason):
        (tmp_path / "scraper.log").write_text("SCRAPER: " + self.LOG.format("ERROR - an error of yesterday\n"))
        (tmp_path / "output").write_text("\n".join(lines) + "\n")
        done = Host(tmp_path, f'while IFS= read -r line; do echo "$line"; done < "{tmp_path}/output"; exit {code}'
                    ).run("run_scraper.sh")
        assert done.returncode == code
        assert done.stderr == f"Pokefin scraper: TCG Player scraper {reason} (log: {tmp_path}/scraper.log)\n"
        assert f"ERROR: TCG Player scraper {reason}\n" in (tmp_path / "scraper.log").read_text()

    def test_a_run_that_cannot_start_says_so_on_stderr(self, tmp_path):
        host = Host(tmp_path, "")
        shutil.rmtree(tmp_path / "venv")
        done = host.run("run_scraper.sh")
        assert done.returncode == 1 and "Virtual environment 'venv' not found" in done.stderr

    def test_a_run_that_never_ends_is_stopped_and_can_still_store_what_it_has(self, tmp_path):
        host = Host(tmp_path, "trap 'echo flushed; exit 143' TERM\necho waiting\nwhile :; do sleep 0.1; done")
        # The real command, with 3 hours and a minute turned into a second each.
        real = os.path.realpath(host.bin / "timeout")
        (host.bin / "timeout").unlink()
        script(host.bin / "timeout", f'''[ "$4" = true ] && exit 0
[ "$1 $2 $3" = "--foreground --kill-after=60 3h" ] || exit 99
exec {real} --foreground --kill-after=5 1 "${{@:4}}"
''')
        done = host.run("run_scraper.sh")
        assert done.returncode == 124
        assert "SCRAPER: flushed" in done.stdout
        assert "still running after 3 hours and was stopped" in done.stdout

    @pytest.mark.parametrize("command", [None, "echo unknown option >&2; exit 125"])
    def test_without_a_usable_timeout_command_the_scraper_runs_all_the_same(self, tmp_path, command):
        host = Host(tmp_path, "echo scraped")
        (host.bin / "timeout").unlink()
        if command:
            script(host.bin / "timeout", command)
        done = host.run("run_scraper.sh")
        assert done.returncode == 0
        assert "SCRAPER: scraped" in done.stdout and "without an overall time limit" in done.stdout

    def test_the_run_does_not_inherit_the_lock(self, tmp_path):
        """Otherwise a leftover Chrome would keep every later run from starting."""
        host = Host(tmp_path, '[ -e /proc/$$/fd/9 ] && echo "holds the lock"; [ -e /proc/$PPID/fd/9 ] && '
                              'echo "timeout holds the lock"; exit 3')
        done = host.run("run_scraper.sh")
        assert done.returncode == 3
        assert "Acquired run lock" in done.stdout and "holds the lock" not in done.stdout


class TestRunWeeklyReport:
    @pytest.mark.parametrize("python, code", [
        ("echo no prices; exit 1", 1),
        ("exit 0", 1),  # says all is well, but there is no PDF
    ])
    def test_a_failure_reaches_cron(self, tmp_path, python, code):
        done = Host(tmp_path, python).run("run_weekly_report.sh")
        assert done.returncode == code
        assert "FAILED (status" in done.stderr
        assert "FAILED (status" in (tmp_path / "reports/weekly_report.log").read_text()

    def test_a_good_report_prints_nothing(self, tmp_path):
        """Whatever a cron job prints is mailed."""
        host = Host(tmp_path, f': > "{tmp_path}/a.pdf"; echo "REPORT_PDF={tmp_path}/a.pdf"')
        done = host.run("run_weekly_report.sh")
        assert (done.returncode, done.stdout, done.stderr) == (0, "", "")

    @pytest.mark.parametrize("code, said", [(0, ""), (2, ""), (1, "Email failed: no such sender (log: ")])
    def test_a_failed_email_reaches_cron_but_the_report_counts(self, tmp_path, code, said):
        host = Host(tmp_path, f"""
case "$1" in
  *send_weekly_email.py) echo "no such sender"; exit {code} ;;
  *) : > "{tmp_path}/a.pdf"; echo "REPORT_PDF={tmp_path}/a.pdf" ;;
esac""")
        done = host.run("run_weekly_report.sh")
        assert done.returncode == 0
        assert done.stderr.startswith(said) and bool(done.stderr) is bool(said)


@pytest.mark.parametrize("name, log", [
    ("run_scraper.sh", "scraper.log"), ("run_weekly_report.sh", "reports/weekly_report.log")])
class TestSettingsFile:
    """~/.config/pokefin/env, which the shell reads."""

    PYTHON = 'echo "got <$A> <$B> <$C>"; exit 3'

    @pytest.mark.parametrize("typed, given", [
        ("plain", "plain"), ("a@example.com,b@example.com", "a@example.com,b@example.com"),
        ("'a@example.com, b@example.com'  # two", "a@example.com, b@example.com"),
        ("'Pokefin Weekly <weekly@example.com>'", "Pokefin Weekly <weekly@example.com>"),
        ("'ab$cd&e;f#g h'", "ab$cd&e;f#g h"), ("'it'\\''s'", "it's"),
    ])
    def test_the_values_the_readme_shows(self, tmp_path, name, log, typed, given):
        host = Host(tmp_path, self.PYTHON)
        host.settings(f"A=1\nB={typed}\nC=3\n")
        done = host.run(name)
        text = (tmp_path / log).read_text()
        assert f"got <1> <{given}> <3>" in text
        assert "single quotes" not in text + done.stderr

    def problem(self, host, log, done):
        """What the run says about the file, which is the same in the log and in cron's mail."""
        text = (host.root / log).read_text()
        said = [line.partition("cannot be read as it is written, ")[2] for line in (text + done.stderr).splitlines()
                if "cannot be read as it is written, " in line]
        said = [line.partition(" (log: ")[0] for line in said]
        assert len(said) == 2 and said[0] == said[1] and "single quotes" in said[0]
        # The value may be a password: it is in neither place.
        assert "efgh" not in text + done.stdout + done.stderr
        return text, said[0]

    @pytest.mark.parametrize("typed", [
        "a@example.com, b@example.com", "abcd efgh ijkl", "ab&efgh", "ab;efgh", "ab$efgh", "ab$9"])
    def test_a_line_that_the_shell_cannot_take_is_named(self, tmp_path, name, log, typed):
        host = Host(tmp_path, self.PYTHON)
        host.settings(f"A=1\nB={typed}\nC=3\n")
        text, said = self.problem(host, log, host.run(name))
        assert "got <1>" in text and "<3>" in text  # the run goes on with the others
        assert said.startswith("see line 2. ")

    @pytest.mark.parametrize("typed", [
        "Pokefin Weekly <weekly@example.com>", "ab(efgh", "ab)efgh", "it's", 'ab"efgh', "ab`efgh", "ab<<efgh"])
    def test_a_line_that_ends_the_reading_says_so(self, tmp_path, name, log, typed):
        """The shell takes nothing below it. For a lone quote it would blame line 5, where nothing is wrong."""
        host = Host(tmp_path, self.PYTHON)
        host.settings(f"A=1\nB={typed}\nC=3\nD='4 5'\nE='6 7'\n")
        text, said = self.problem(host, log, host.run(name))
        assert "got <1>" in text and "<3>" not in text
        assert said.startswith("see line 2; some or all lines from line 2 on were not loaded. ")

    @pytest.mark.parametrize("last", ["# the owner's site", "E=don't", "E='6 7'\nF=don't"])
    def test_a_lone_quote_with_a_second_one_further_down(self, tmp_path, name, log, last):
        """The shell takes everything between the two for one value, and finds nothing wrong with it."""
        host = Host(tmp_path, self.PYTHON)
        host.settings(f"A=1\nB=it's\nC=3\n{last}\n")
        text, said = self.problem(host, log, host.run(name))
        assert "got <1>" in text and "<3>" not in text
        assert said.startswith("see line 2; some or all lines from line 2 on were not loaded. ")

    def test_a_file_saved_by_a_windows_editor(self, tmp_path, name, log):
        host = Host(tmp_path, self.PYTHON)
        host.settings("\ufeffA=1\r\n\r\n# the owner's site\r\nB='2 2'\r\nC=3\r\n")
        done = host.run(name)
        text = (tmp_path / log).read_bytes().decode()
        assert "got <1> <2 2> <3>" in text
        assert "single quotes" not in text + done.stderr

    def test_both_kinds_in_one_file(self, tmp_path, name, log):
        host = Host(tmp_path, self.PYTHON)
        host.settings("A=1\nX=ab$efgh\nB=Pokefin Weekly <weekly@example.com>\nC=3")
        text, said = self.problem(host, log, host.run(name))
        assert "got <1> <> <>" in text
        assert said.startswith("see line 2 3; some or all lines from line 3 on were not loaded. ")

    def test_a_bad_last_line_without_a_line_break(self, tmp_path, name, log):
        host = Host(tmp_path, self.PYTHON)
        host.settings("A=1\nC=3\nB=it's")
        text, said = self.problem(host, log, host.run(name))
        assert "got <1> <> <3>" in text and said.startswith("see line 3; ")

    def test_no_file(self, tmp_path, name, log):
        done = Host(tmp_path, self.PYTHON).run(name)
        assert done.returncode == 3 and "WARN" in (tmp_path / log).read_text()
        assert "single quotes" not in done.stderr
