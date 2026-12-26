#!/usr/bin/env bash
# Copyright (c)  MageLens
# SPDX-License-Identifier: Elastic-2.0
# License: see LICENSE in the repository root.

# Bundled from @magelens/core/compose-project/v1. Source with Bash 3.2+.

# Read only the requested literal assignment. Never source an application .env.
_core_compose_setting() {
    local file=$1 key=$2
    [[ -e "$file" ]] || return 0
    awk -v key="$key" '
        BEGIN { assignment = "^[[:space:]]*" key "[[:space:]]*=[[:space:]]*" }
        sub(assignment, "") { value = $0 }
        END {
            sub(/[[:space:]]+#.*$/, "", value)
            sub(/[[:space:]]+$/, "", value)
            if (value ~ /^".*"$/ || value ~ /^\047.*\047$/)
                value = substr(value, 2, length(value) - 2)
            print value
        }
    ' "$file"
}

_core_compose_write_setting() {
    local file=$1 key=$2 value=$3 temporary
    temporary=$(mktemp "$file.XXXXXX") || return 1
    if ! cp -p "$file" "$temporary" || ! awk -v key="$key" -v value="$value" '
        $0 !~ ("^[[:space:]]*" key "[[:space:]]*=") { print }
        END { print key "=" value }
    ' "$file" > "$temporary" || ! mv "$temporary" "$file"; then
        rm -f "$temporary"
        return 1
    fi
}

core_configure_application_domain() {
    local file=$1 fallback=$2 requested=${3:-} saved domain LC_ALL=C
    saved=$(_core_compose_setting "$file" APPLICATION_DOMAIN) || return 1
    domain=${requested:-${APPLICATION_DOMAIN:-$saved}}
    if [[ -z "$domain" && -t 0 ]]; then
        read -r -p "Test domain [$fallback]: " domain || return 1
    fi
    domain=${domain:-$fallback}
    if [[ ${#domain} -gt 253 || ! "$domain" =~ ^([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$ ]]; then
        printf 'Enter a domain name such as %s, without a scheme, port, or path.\n' "$fallback" >&2
        return 1
    fi
    domain=$(printf '%s' "$domain" | tr '[:upper:]' '[:lower:]') || return 1
    _core_compose_write_setting "$file" APPLICATION_DOMAIN "$domain" || return 1
    export APPLICATION_DOMAIN="$domain"
}

_core_check_compose_name() {
    local selected=$1 pin=$2 recorded='' LC_ALL=C
    local valid='^[a-z0-9][a-z0-9_-]*$'
    if [[ ! "$selected" =~ $valid ]]; then
        printf 'Invalid Compose project name. Use lowercase letters, digits, hyphens or underscores, starting with a lowercase letter or digit.\n' >&2
        return 1
    fi
    if [[ -e "$pin" || -L "$pin" ]]; then
        if [[ ! -f "$pin" ]] || ! recorded=$(cat "$pin") || [[ ! "$recorded" =~ $valid ]]; then
            printf 'Cannot read the recorded Compose project name from %s.\n' "$pin" >&2
            return 1
        fi
    fi
    if [[ -n "$recorded" && "$selected" != "$recorded" ]]; then
        printf 'This installation uses Compose project "%s" and is refusing to switch to "%s" and different database volumes. Keep COMPOSE_PROJECT_NAME=%s in .env and unset conflicting environment overrides. To use another project name, install in a separate directory with its own domain and ports.\n' "$recorded" "$selected" "$recorded" >&2
        return 1
    fi
}

core_resolve_compose_project() {
    local file=$1 pin=$2 fallback=$3 requested=${4:-} saved selected
    saved=$(_core_compose_setting "$file" COMPOSE_PROJECT_NAME) || return 1
    selected=${requested:-${COMPOSE_PROJECT_NAME:-${saved:-$fallback}}}
    _core_check_compose_name "$selected" "$pin" || return 1
    export COMPOSE_PROJECT_NAME="$selected"
}

# Call under the installer's workflow lock, before creating volumes.
core_save_compose_project() {
    local file=$1 pin=$2 temporary
    _core_check_compose_name "${COMPOSE_PROJECT_NAME:-}" "$pin" || return 1
    _core_compose_write_setting "$file" COMPOSE_PROJECT_NAME "$COMPOSE_PROJECT_NAME" || return 1
    if [[ -f "$pin" ]]; then return 0; fi
    temporary=$(mktemp "$pin.XXXXXX") || return 1
    if ! printf '%s\n' "$COMPOSE_PROJECT_NAME" > "$temporary" || ! mv "$temporary" "$pin"; then
        rm -f "$temporary"
        return 1
    fi
}

# Stop at the command. A service's own -p argument is unrelated to Compose.
core_check_compose_command() {
    local resolve=$1 verify=$2 requested=''
    shift 2
    while (( $# )); do
        case "$1" in
            -p|--project-name)
                shift
                requested=${1:-} ;;
            -p=*|--project-name=*) requested=${1#*=} ;;
            -p?*) requested=${1#-p} ;;
            --ansi|--env-file|-f|--file|--parallel|--profile|--progress|--project-directory)
                [[ $# -gt 1 ]] || return 1
                shift 2
                continue ;;
            -*) shift; continue ;;
            *) break ;;
        esac
        if [[ -z "$requested" || "$requested" == -* ]]; then
            printf 'Compose --project-name requires a name.\n' >&2
            return 1
        fi
        shift
    done
    "$resolve" "$requested" || return 1
    case "${1:-}" in
        config|version) return 0 ;;
        *) "$verify" "${1:-}" ;;
    esac
}

_core_check_compose_containers() {
    local checkout=$1 containers service directory
    # Standalone containers can inherit the project and service labels.
    containers=$(docker ps -a --filter label=com.docker.compose.config-hash \
        --filter "label=com.docker.compose.project=$COMPOSE_PROJECT_NAME" \
        --format '{{.Label "com.docker.compose.service"}}\t{{.Label "com.docker.compose.project.working_dir"}}') || return 1
    while IFS=$'\t' read -r service directory; do
        [[ -n "$service" ]] || continue
        if [[ -d "$directory" ]]; then
            directory=$(cd -- "$directory" && pwd -P) || return 1
        fi
        if [[ "$directory" != "$checkout" ]]; then
            printf 'Compose project "%s" has %s containers from another checkout: %s\nCurrent checkout: %s\nRun commands from the owning checkout. Use a separate Docker project, domain and ports for a separate installation. Do not change the project name of an existing database.\n' \
                "$COMPOSE_PROJECT_NAME" "$service" "${directory:-unknown directory}" "$checkout" >&2
            return 1
        fi
    done <<< "$containers"
}

core_compose_volume() {
    docker volume ls --format '{{.Name}}' --filter "name=^${COMPOSE_PROJECT_NAME}_${1}$"
}

core_verify_compose_checkout() {
    local root=$1 key=$2 label=$3 command=${4:-} checkout volume owner
    checkout=$(cd -- "$root" && pwd -P) || return 1
    _core_check_compose_containers "$checkout" || return 1

    # A volume survives 'down' and can outlive every container in the project.
    volume=$(core_compose_volume "$key") || return 1
    if [[ -z "$volume" ]]; then
        case "$command" in
            up|run|create) ;;
            *) return 0 ;;
        esac
        volume="${COMPOSE_PROJECT_NAME}_$key"
        # Docker atomically creates the volume or returns the existing one.
        # Always inspect the winner before allowing Compose to attach it.
        docker volume create --label "$label=$checkout" \
            --label "com.docker.compose.project=$COMPOSE_PROJECT_NAME" \
            --label "com.docker.compose.volume=$key" "$volume" >/dev/null || return 1
    fi
    owner=$(docker volume inspect -f "{{index .Labels \"$label\"}}" "$volume") || return 1
    if [[ -z "$owner" ]]; then
        printf 'Database volume %s has no checkout label. Verify its origin and back up the data before restoring it into a separate project.\n' "$volume" >&2
        return 1
    fi
    if [[ "$owner" != "$checkout" ]]; then
        printf 'Database volume %s belongs to another checkout. Run commands from the owning checkout or choose a separate project name.\n' "$volume" >&2
        return 1
    fi
}
