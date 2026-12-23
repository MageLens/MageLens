#!/usr/bin/env bash
# Copyright (c)  MageLens
# SPDX-License-Identifier: Elastic-2.0
# License: see LICENSE in the repository root.

set -euo pipefail
# Only the resource registered by this job's harness may be removed.
[[ -f "$RUNNER_TEMP/magelens-resource" ]] || exit 0
read -r project scratch < "$RUNNER_TEMP/magelens-resource"
[[ "$project" == magelens-e2e-* && "$scratch" == "${MAGELENS_TEST_TMPDIR:-/tmp}"/magelens-e2e.* ]]
source "$(dirname "$0")/../e2e-volumes.sh"
result=0
collect_e2e_anonymous_volumes "$project" || result=1
if [[ -f "$scratch/.runtime/docker-magento/compose/compose.yaml" ]]; then
    (cd "$scratch" && ./bin/application-compose --profile '*' down --volumes --remove-orphans)
fi
remove_e2e_anonymous_volumes || result=1
if docker volume inspect "${project}_composerdata" >/dev/null 2>&1; then
    docker volume rm "${project}_composerdata"
fi
[[ -z "$(docker ps -aq --filter "label=com.docker.compose.project=$project")" ]]
[[ -z "$(docker volume ls -q --filter "label=com.docker.compose.project=$project")" ]]
rm -rf "$scratch"
exit "$result"
