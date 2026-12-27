#!/bin/bash

set -o pipefail

# Set variables
PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LOG_FILE="$PROJECT_DIR/scraper.log"

# Function to log with timestamp to both console and file
log_message() {
    local message="$(date '+%Y-%m-%d %H:%M:%S') - $1"
    echo "$message" | tee -a "$LOG_FILE"
}

# An error also goes to stderr. A crontab line that ends in >/dev/null then
# mails the failed runs only.
log_error() {
    log_message "ERROR: $1"
    echo "Pokefin scraper: $1 (log: $LOG_FILE)" >&2
}

echo "Starting Pokefin..."

# Navigate to project directory
cd "$PROJECT_DIR" || {
    log_error "Cannot change to directory $PROJECT_DIR"
    exit 1
}

log_message "Changed to directory: $PROJECT_DIR"

# One scraper run at a time (review F086). cron starts a run every 4 hours; a
# run slowed down by TCGplayer must not overlap the next one. The lock belongs
# to file descriptor 9 of this shell, so the kernel releases it when this
# script exits for any reason (including kill -9): there is never a stale lock
# to clean up. main.py gets fd 9 closed (see below) so a leftover Chrome
# process can never keep the lock alive.
LOCK_FILE="$PROJECT_DIR/.scraper.lock"
if command -v flock >/dev/null 2>&1; then
    if ! exec 9>"$LOCK_FILE"; then
        log_error "cannot open lock file $LOCK_FILE"
        exit 1
    fi
    if ! flock -n 9; then
        log_message "Another scraper run still holds $LOCK_FILE; skipping this run"
        exit 0
    fi
    log_message "Acquired run lock $LOCK_FILE"
else
    log_message "WARN: flock not found; running without a run lock (install util-linux)"
fi

# Load secrets from the out-of-tree env file, described in load_env.sh.
. "$PROJECT_DIR/load_env.sh"
if load_env_file; then
    [ -z "$ENV_PROBLEM" ] || log_error "$ENV_PROBLEM"
    log_message "Loaded env from $ENV_FILE"
else
    log_message "WARN: $ENV_FILE not found; secrets_loader.py will fall back to secretsFile.py"
fi

# Check if virtual environment exists
if [ ! -d "venv" ]; then
    log_error "Virtual environment 'venv' not found"
    exit 1
fi

log_message "Virtual environment found"

# Activate virtual environment
# shellcheck disable=SC1091
source venv/bin/activate || {
    log_error "Failed to activate virtual environment"
    exit 1
}

log_message "Virtual environment activated"

# Check if main.py exists
if [ ! -f "main.py" ]; then
    log_error "main.py not found"
    deactivate
    exit 1
fi

log_message "main.py found"

# No run may hold the lock for good: after 3 hours main.py gets a SIGTERM, which
# makes it store what it has collected, and a minute later a SIGKILL. A run takes
# about 20 minutes. --foreground keeps Ctrl-C working in a terminal. macOS has
# no `timeout`; the run then has only the time limits of its requests.
RUN_LIMIT=()
if timeout --foreground --kill-after=60 3h true >/dev/null 2>&1; then
    RUN_LIMIT=(timeout --foreground --kill-after=60 3h)
else
    log_message "WARN: no usable timeout command; running without an overall time limit"
fi

# Run the Python script
log_message "Starting TCG Player scraper execution"
log_size=$(wc -c < "$LOG_FILE")

# Capture both stdout and stderr, display on console and log to file
# 9>&- : main.py and the Chrome it starts do not inherit the lock descriptor.
"${RUN_LIMIT[@]}" python main.py --run-now 9>&- 2>&1 | while IFS= read -r line; do
    echo "SCRAPER: $line" | tee -a "$LOG_FILE"
done

# Capture the exit status properly
exit_code=${PIPESTATUS[0]}

# Check exit status
if [ "$exit_code" -eq 0 ]; then
    log_message "TCG Player scraper completed successfully"
elif [ "$exit_code" -eq 124 ]; then
    log_error "TCG Player scraper was still running after 3 hours and was stopped (exit code 124)"
elif [ "$exit_code" -eq 130 ] || [ "$exit_code" -eq 143 ]; then
    log_error "TCG Player scraper was stopped before it finished (exit code $exit_code)"
else
    # The reason: the last error that main.py logged in this run, or else the last
    # line without a log level, which is the exception it ended with. Errors about
    # one product are indented, and "Immediate run finished" only points at the others.
    output=$(tail -c "+$((log_size + 1))" "$LOG_FILE" | sed -n 's/^SCRAPER: \(.*[^ ].*\)$/\1/p')
    reason=$(printf '%s\n' "$output" | sed -n '/ - ERROR - Immediate run finished/d; s/^.* - ERROR - \([^ ]\)/\1/p' | tail -n 1)
    [ -n "$reason" ] || reason=$(printf '%s\n' "$output" | sed '/ - [A-Z]* - /d' | tail -n 1)
    log_error "TCG Player scraper failed with exit code $exit_code${reason:+: $reason}"
fi

# Deactivate virtual environment
deactivate
log_message "Virtual environment deactivated"
echo "Script completed!"
exit "$exit_code"
