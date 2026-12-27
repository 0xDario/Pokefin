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
# says which lines the shell could not take as they are written. It loads the
# others, but at a syntax error, such as a bracket, the shell stops reading, and
# it takes everything between two lone quotes for one value. ENV_PROBLEM then
# also says from which line on settings are missing.
load_env_file() {
    [ -f "$ENV_FILE" ] || return 1

    # Without the marks that Windows editors leave: one at the start of the file,
    # and a carriage return at the end of each line, which would be part of the value.
    local text
    text=$(LC_ALL=C sed -e $'1s/^\xef\xbb\xbf//' -e $'s/\r$//' "$ENV_FILE") || { ENV_PROBLEM="$ENV_FILE cannot be read"; return 0; }

    # First on trial, because the shell goes on after a bad line without a word
    # in its exit code. Only line numbers are kept: its messages quote the values.
    local message line number numbers="" count=0 stop=""
    message=$( { LC_ALL=C; set -u; . /dev/stdin <<< "$text"; } 2>&1 >/dev/null )

    # The first line that is wrong by itself. The shell would blame a later one, a
    # good one with the quote that closes an earlier one, or none at all.
    # (-n only checks the syntax and runs nothing.)
    while IFS= read -r line; do
        count=$((count + 1))
        [ -z "$(LC_ALL=C "$BASH" -n <<< "$line" 2>&1)" ] || { stop=$count; break; }
    done 2>/dev/null <<< "$text"

    if [ -n "$message$stop" ]; then
        while IFS= read -r line; do
            case "$line" in
                "/dev/stdin: line "*)
                    number="${line#"/dev/stdin: line "}"
                    number="${number%%:*}"
                    [ -z "$stop" ] || [ "$number" -lt "$stop" ] || continue
                    case " $numbers " in *" $number "*) ;; *) numbers="$numbers $number" ;; esac ;;
            esac
        done <<< "$message"
        numbers="$numbers${stop:+ $stop}"
        ENV_PROBLEM="$ENV_FILE cannot be read as it is written${numbers:+, see line$numbers}${stop:+; some or all lines from line $stop on were not loaded}. Put values with spaces or symbols in single quotes"
    fi

    # Without -u, which would end the calling script at PASS=ab$cd.
    local options="$-"
    set -a +u
    # shellcheck disable=SC1091
    . /dev/stdin <<< "$text" 2>/dev/null
    set +a
    case "$options" in *u*) set -u ;; esac
}
