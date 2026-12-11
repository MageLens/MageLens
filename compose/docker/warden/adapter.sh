#!/usr/bin/env bash
# Copyright (c)  MageLens
# SPDX-License-Identifier: Elastic-2.0
# License: see LICENSE in the repository root.

# Source from a host command with MAGELENS_WARDEN_PROJECT set to the project root.
warden_env() (
    if [[ ${MAGELENS_WARDEN_PROJECT:-} != /* ]]; then
        printf '%s\n' 'Set MAGELENS_WARDEN_PROJECT to the absolute Warden project root.' >&2
        return 1
    fi
    unset CDPATH
    cd -P -- "$MAGELENS_WARDEN_PROJECT" || return
    # Warden searches parent directories. Never fall through to a different project.
    if [[ ! -f .env ]]; then
        printf '%s\n' 'The selected directory needs a Warden project .env.' >&2
        return 1
    fi
    local env_file=./.env link_dir project_root=$PWD
    while [[ -L "$env_file" ]]; do
        env_file=$(readlink "$env_file") || return
        [[ "$env_file" == /* ]] || env_file=./$env_file
        link_dir=$(dirname "$env_file") || return
        # Warden changes directory to the link's parent. Check both the filesystem
        # target and Warden's logical cd (they can differ for symlinks with "..").
        if [[ ! "$link_dir" -ef . ]] || ! (cd -- "$link_dir" && [[ . -ef "$project_root" ]]); then
            printf '%s\n' 'Select the Warden root directly. Its .env link must stay in the selected Warden project root.' >&2
            return 1
        fi
    done
    if ! grep -q '^WARDEN_ENV_NAME=' .env || ! grep -q '^WARDEN_ENV_TYPE=' .env; then
        printf '%s\n' 'The selected directory needs a Warden project .env.' >&2
        return 1
    fi
    warden env "$@"
)

warden_exec() {
    local service=$1 options=()
    shift
    while [[ ${1-} == -e ]]; do
        if (( $# < 2 )); then
            printf '%s\n' 'Expected a variable after -e.' >&2
            return 2
        fi
        options+=(-e "$2")
        shift 2
    done
    warden_env exec -T ${options[@]+"${options[@]}"} "$service" "$@"
}

php_exec() { warden_exec php-fpm "$@"; }
web_exec() { warden_exec nginx "$@"; }
runner_exec() { warden_exec runner "$@"; }

# Compose --wait accepts running containers without a health check, including stock Warden services.
warden_require_healthy() {
    local timeout=$1 service states state deadline pending
    shift
    for service in "$@"; do
        deadline=$((SECONDS + timeout))
        while :; do
            states=$(warden_env ps --format '{{.State}} {{.Health}}' "$service") || return
            pending=0
            while IFS= read -r state; do
                case "$state" in
                    'running healthy') ;;
                    'running starting'|'running unhealthy') pending=1 ;;
                    *)
                        printf 'MageLens requires a running %s service with a health check.\n' "$service" >&2
                        return 1 ;;
                esac
            done <<< "$states"
            (( pending )) || break
            if (( SECONDS >= deadline )); then
                printf '%s failed to report healthy within %s seconds.\n' "$service" "$timeout" >&2
                return 1
            fi
            sleep 1 || return
        done
    done
}

start_environment() {
    local services service
    services=$(warden_env config --services) || return 1
    for service in php-fpm nginx runner; do
        if ! grep -Fxq "$service" <<< "$services"; then
            printf 'Enable the %s service in the selected Warden project before starting coverage.\n' "$service" >&2
            return 1
        fi
    done

    # Start the configured stack, including the project's chosen cache and search services.
    if warden_env up -d --wait --wait-timeout 180 && warden_require_healthy 0 php-fpm nginx runner; then
        return 0
    fi
    warden_env logs --tail 80 php-fpm nginx runner >&2 || true
    return 1
}

restart_php_process() {
    warden_env restart --no-deps -t 60 php-fpm || return
    warden_require_healthy 60 php-fpm
}
