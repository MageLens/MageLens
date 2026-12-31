#!/usr/bin/env bash
# Copyright (c)  MageLens
# SPDX-License-Identifier: Elastic-2.0
# License: see LICENSE in the repository root.

set -euo pipefail
cd "$(dirname "$0")/.."
result=0
export MAGELENS_E2E_MODE=${MAGELENS_E2E_MODE:-production}
export MAGELENS_MATRIX_REPORT=${MAGELENS_MATRIX_REPORT:-$PWD/compose/.runtime/e2e/matrix-comparison.json}
mkdir -p "$(dirname "$MAGELENS_MATRIX_REPORT")"
printf '{"passed":false,"status":"running"}\n' > "$MAGELENS_MATRIX_REPORT"
results=$(mktemp -d "${MAGELENS_TEST_TMPDIR:-/tmp}/magelens-matrix.XXXXXX")
trap 'rm -rf "$results"' EXIT
reports=()
bash tests/project-isolation.sh || result=1
cases=$(node -e 'for (const {platform, theme, runner, php} of require("./tests/ci/cases.cjs").cases) console.log(platform, theme, runner, php)')
while read -r platform theme runner php; do
    output="$results/$platform-$theme-$runner"
    if MAGELENS_E2E_RESULT_FILE="$output" MAGELENS_E2E_PLATFORM="$platform" MAGELENS_E2E_THEME="$theme" \
        MAGELENS_E2E_RUNNER="$runner" MAGELENS_E2E_PHP="$php" bash tests/e2e-isolated.sh </dev/null; then
        reports+=("$(cat "$output")")
    else result=1; fi
done <<< "$cases"
if (( result == 0 )); then
    bash tests/host-node tests/compare-matrix.cjs "${reports[@]}" || result=1
else
    printf '{"passed":false,"status":"installation-failed"}\n' > "$MAGELENS_MATRIX_REPORT"
fi
exit "$result"
