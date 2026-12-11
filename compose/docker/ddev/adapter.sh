#!/usr/bin/env bash
# Copyright (c)  MageLens
# SPDX-License-Identifier: Elastic-2.0
# License: see LICENSE in the repository root.

# Source from a host command with MAGELENS_DDEV_PROJECT set to the project root.
ddev_project() (
    if [[ ${MAGELENS_DDEV_PROJECT:-} != /* ]]; then
        printf '%s\n' 'Set MAGELENS_DDEV_PROJECT to the absolute DDEV project root.' >&2
        return 1
    fi
    unset CDPATH
    cd -P -- "$MAGELENS_DDEV_PROJECT" || return
    # DDEV searches parent directories. Never fall through to a different project.
    if [[ ! -f .ddev/config.yaml ]]; then
        printf '%s\n' 'The selected directory needs a DDEV project .ddev/config.yaml.' >&2
        return 1
    fi
    ddev "$@"
)

# Quotes each argument for POSIX sh: DDEV runs exec strings with bash -c in web and with sh
# (dash, which has no $'...' quoting) in other services.
ddev_quote() {
    local argument quoted='' quote="'" escaped="'\\''"
    for argument; do quoted+="'${argument//$quote/$escaped}' "; done
    printf '%s' "$quoted"
}

ddev_exec() {
    local service=$1 options=()
    shift
    while [[ ${1-} == -e ]]; do
        if (( $# < 2 )) || [[ $2 != *=* ]]; then
            printf '%s\n' 'Expected NAME=VALUE after -e.' >&2
            return 2
        fi
        options+=("$2")
        shift 2
    done
    # ddev exec --raw keeps argv but drops stdin, so pass one quoted command string instead.
    # DDEV 1.25 selects raw exec whenever --raw is given, even as --raw=false.
    # DDEV has no -T: it allocates a TTY when stdin and stdout are terminals, so stdout goes
    # through a pipe. Piped stdin is still forwarded.
    ddev_project exec -s "$service" "$(ddev_quote env -- ${options[@]+"${options[@]}"} "$@")" | cat
    return "${PIPESTATUS[0]}"
}

php_exec() { ddev_exec web "$@"; }
web_exec() { ddev_exec web "$@"; }
runner_exec() { ddev_exec runner "$@"; }

# ddev start waits for every service health check, including the runner's.
start_environment() {
    if ddev_project start -y >&2 && ddev_exec web true && ddev_exec runner true; then
        return 0
    fi
    ddev_project logs -s web --tail 80 >&2 || true
    ddev_project logs -s runner --tail 80 >&2 || true
    return 1
}

restart_php_process() {
    local deadline=$((SECONDS + 60))
    ddev_exec web supervisorctl restart php-fpm >/dev/null || return
    # /healthcheck.sh sleeps for a minute once the container was healthy, so poll PHP-FPM's status page.
    until ddev_exec web curl -fsS -o /dev/null http://127.0.0.1/phpstatus 2>/dev/null; do
        if (( SECONDS >= deadline )); then
            printf '%s\n' 'PHP-FPM failed to report healthy within 60 seconds.' >&2
            return 1
        fi
        sleep 1 || return
    done
}
