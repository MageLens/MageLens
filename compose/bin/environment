#!/usr/bin/env bash
# Copyright (c)  MageLens
# SPDX-License-Identifier: Elastic-2.0
# License: see LICENSE in the repository root.

# Environment adapter v1 for a Compose project built from Mark Shust's Docker Magento.
# Source this file after defining `dc`, the consumer's Docker Compose command for the project.

# Runs a command in a service. Leading `-e NAME=VALUE` pairs set environment variables.
environment_exec() {
    local service=$1 options=()
    shift
    while [[ "${1-}" == -e ]]; do
        options+=("$1" "$2")
        shift 2
    done
    dc exec -T ${options[@]+"${options[@]}"} "$service" "$@"
}
# PHP-FPM and the Magento CLI.
php_exec() { environment_exec phpfpm "$@"; }
# The web server that serves the shop and the published report.
web_exec() { environment_exec app "$@"; }
# The browser runner.
runner_exec() { environment_exec runner "$@"; }
# Starts every service a coverage run needs and waits until they are healthy.
start_environment() {
    dc up -d --wait --wait-timeout 180 db redis opensearch phpfpm app runner && return 0
    dc logs --tail 80 db redis opensearch phpfpm app runner >&2 || true
    return 1
}
# Gives PHP a fresh process, for example after a PHP setting changed.
restart_php_process() {
    dc restart -t 60 phpfpm || return
    dc up -d --wait --wait-timeout 60 phpfpm
}
