#!/bin/bash

# Makes the weekly backup of the database. cron calls it once a day, and
# backup_database.py says what it does. The first time, run it with --setup.

PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$PROJECT_DIR" || exit 1

# The setup takes the project's address from the scraper's settings, and the
# email server of the weekly report. Afterwards the backup has its own file.
if [ "$1" = "--setup" ]; then
    . "$PROJECT_DIR/load_env.sh"
    load_env_file
    [ -z "$ENV_PROBLEM" ] || echo "$ENV_PROBLEM" >&2
fi

PYTHON="$PROJECT_DIR/venv/bin/python"
[ -x "$PYTHON" ] || PYTHON=python3
exec "$PYTHON" "$PROJECT_DIR/backup_database.py" "$@"
