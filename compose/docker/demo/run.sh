#!/usr/bin/env bash
# Copyright (c)  MageLens
# SPDX-License-Identifier: Elastic-2.0
# License: see LICENSE in the repository root.

source "$(dirname "$0")/../../bin/common"
source_core environment-adapter/v1/markshust.sh

# Only the sample's journey name crosses from the runner to the host. Return the
# prepared data through a pipe, never a report file or a network service.
variant=$1
shift
shop=$(php_exec bash /application/docker/php/base-url.sh --print)
shop_env=(-e MAGENTO_BASE_URL="$shop" -e MAGENTO_DB_HOST=db -e MAGENTO_ADMIN_USER="${MAGENTO_ADMIN_USER:-application}")
if [[ "$1" == --restore-show-author ]]; then
    php_exec "${shop_env[@]}" node /application/docker/demo/prepare.cjs "$variant" "$1" </dev/null
    exit 0
fi
if [[ "$1" == --configure-store ]]; then
    MAGELENS_MAGERUN_PREPARE=1 ./bin/n98-magerun2 </dev/null >&2
    php_exec "${shop_env[@]}" node /application/docker/demo/prepare.cjs "$variant" </dev/null
    exit 0
fi
relay=$(mktemp -d "${TMPDIR:-/tmp}/magelens-demo.XXXXXX")
trap 'rm -rf -- "$relay"' EXIT
mkfifo "$relay/responses"
runner_exec bash bin/runner-suite run node docker/demo/runner.cjs "$@" < "$relay/responses" |
    while IFS= read -r journey; do
        [[ "$journey" =~ ^[a-zA-Z]+$ ]] || fail 'Invalid sample journey.'
        if response=$(web_exec cat /etc/nginx/certs/nginx.crt </dev/null |
            php_exec "${shop_env[@]}" -e MAGENTO_CA_FILE=- \
                node /application/docker/demo/prepare.cjs "$variant" "$journey"); then
            printf '%s\n' "$response"
        else
            printf 'null\n'
        fi
    done > "$relay/responses"
