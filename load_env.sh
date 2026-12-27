# Reads the settings file for run_scraper.sh and run_weekly_report.sh, which
# source this file. Expected contents, chmod 600: one KEY=VALUE per line, no
# 'export'. The shell runs the file, so a value with a space or a symbol such as
# & $ ; # < needs single quotes: SMTP_PASS='abcd efgh'
#   SUPABASE_URL=https://<ref>.supabase.co
#   SUPABASE_SERVICE_ROLE_KEY=sb_secret_...
#   REVALIDATE_URL=https://www.pokefin.ca/api/revalidate  (no redirect)
#   REVALIDATE_SECRET=<same value as the Vercel env var>
# and, for the weekly email, what the README lists under "Emailing the edition".
# Set POKEFIN_ENV_FILE if your secrets live elsewhere.
ENV_FILE="${POKEFIN_ENV_FILE:-$HOME/.config/pokefin/env}"
ENV_PROBLEM=""

# Exports the settings. Returns 1 when there is no such file. ENV_PROBLEM then
# says which lines the shell could not take as they are written; it still loads
# the others.
load_env_file() {
    [ -f "$ENV_FILE" ] || return 1

    # First on trial, because the shell goes on after a bad line without a word
    # in its exit code. Only line numbers are kept: its messages quote the values.
    local message line number numbers=""
    message=$( { LC_ALL=C; set -u; . "$ENV_FILE"; } 2>&1 >/dev/null )
    if [ -n "$message" ]; then
        while IFS= read -r line; do
            case "$line" in
                "$ENV_FILE: line "*)
                    number="${line#"$ENV_FILE: line "}"
                    number="${number%%:*}"
                    case " $numbers " in *" $number "*) ;; *) numbers="$numbers $number" ;; esac ;;
            esac
        done <<< "$message"
        ENV_PROBLEM="$ENV_FILE cannot be read as it is written${numbers:+, see line$numbers}. Put values with spaces or symbols in single quotes"
    fi

    # Without -u, which would end the calling script at PASS=ab$cd.
    local options="$-"
    set -a +u
    # shellcheck disable=SC1090
    . "$ENV_FILE" 2>/dev/null
    set +a
    case "$options" in *u*) set -u ;; esac
}
