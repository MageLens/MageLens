#!/usr/bin/env bash
# Copyright (c)  MageLens
# SPDX-License-Identifier: Elastic-2.0
# License: see LICENSE in the repository root.

set -euo pipefail
source "$(dirname "$0")/common.sh"
preflight
source_core compose-project/v1/isolation.sh
core_compose_isolation "$ROOT" magelens "${MAGELENS_TEST_TMPDIR:-/tmp}" io.magelens.checkout MAGELENS_CHECKOUT
