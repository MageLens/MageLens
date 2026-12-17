#!/usr/bin/env bash
# Copyright (c)  MageLens
# SPDX-License-Identifier: Elastic-2.0
# License: see LICENSE in the repository root.

# Compose reattaches anonymous volumes by name when it recreates a container.
# Capture them before down removes the containers and their mount information.
collect_e2e_anonymous_volumes() {
    local containers mounts volume anonymous
    e2e_anonymous_volumes=()
    containers=$(docker ps -aq --filter "label=com.docker.compose.project=$1") || return 1
    [[ -n "$containers" ]] || return 0
    mounts=$(printf '%s\n' "$containers" | xargs docker inspect --format '{{range .Mounts}}{{if eq .Type "volume"}}{{println .Name}}{{end}}{{end}}') || return 1
    while read -r volume; do
        [[ "$volume" =~ ^[0-9a-f]{64}$ ]] || continue
        # An external volume can have the same name format. Require Docker's marker.
        anonymous=$(docker volume ls -q --filter "name=^$volume$" --filter label=com.docker.volume.anonymous) || return 1
        [[ "$anonymous" != "$volume" ]] || e2e_anonymous_volumes+=("$volume")
    done <<< "$mounts"
}

remove_e2e_anonymous_volumes() {
    # Force skips volumes already removed by down --volumes.
    (( ${#e2e_anonymous_volumes[@]} == 0 )) || docker volume rm --force "${e2e_anonymous_volumes[@]}" >/dev/null
}
