#!/usr/bin/env bash
# Copyright (c)  MageLens
# SPDX-License-Identifier: Elastic-2.0
# License: see LICENSE in the repository root.

set -euo pipefail
source "$(dirname "$0")/common.sh"
# Isolated installs stage the verified Core archive. Release builds use the contributor lock.
check=.runtime/core/browser-runner/v1/check-container.sh
if [[ ! -f "$check" ]]; then check="$REPOSITORY_ROOT/node_modules/@magelens/core/browser-runner/v1/check-container.sh"; fi
exec bash "$check" "$@"
