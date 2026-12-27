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
        for name in ("run_scraper.sh", "run_weekly_report.sh"):
            shutil.copy(os.path.join(REPO_ROOT, name), root / name)
        (root / "main.py").write_text("")
        script(root / "venv/bin/python", python)
        (root / "venv/bin/activate").write_text(
            f'OLD_PATH="$PATH"; PATH="{root}/venv/bin:$PATH"; deactivate() {{ PATH="$OLD_PATH"; }}\n')
        # A PATH of our own, so that a command can be left out.
        self.bin = root / "bin"
        self.bin.mkdir()
        for command in ("bash", "date", "tee", "dirname", "basename", "mkdir", "sed", "tail", "sleep", "flock", "true",
                        "timeout", "readlink"):
            os.symlink(shutil.which(command), self.bin / command)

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
