#!/usr/bin/env bash
# Copyright (c)  MageLens
# SPDX-License-Identifier: Elastic-2.0
# License: see LICENSE in the repository root.
set -euo pipefail

# Installs a disposable Mage-OS store on DDEV, covers it from this checkout and checks
# that the store is unchanged afterwards. DDEV_E2E_DIR is an empty directory outside the checkout.
# Usage: tests/ddev/e2e.sh [playwright|cypress]
root=$(cd "$(dirname "$0")/../.." && pwd)
runner=${1:-playwright}
case $runner in
    playwright) specs=Test/Playwright spec=$root/tests/ddev/todo.spec.js failing=failing.spec.js options=() download='' passing=1 ;;
    cypress) specs=Test/Cypress spec=$root/tests/fixtures/todo/todo.cy.js failing=failing.cy.js options=(--cypress)
        download=$root/tests/ddev/download.cy.js passing=2 ;;
    *) echo 'Usage: tests/ddev/e2e.sh [playwright|cypress]' >&2; exit 2 ;;
esac
project=$(mktemp -d "${DDEV_E2E_DIR:?Set DDEV_E2E_DIR to a directory outside the checkout}/shop-XXXXXXXX")
evidence=$(mktemp -d "$DDEV_E2E_DIR/evidence-XXXXXXXX")
name=magelens-ddev-e2e-$(basename "$project" | tr 'A-Z' 'a-z' | tr -cd 'a-z0-9-')
cd "$project"
cleanup() {
    local rc=$?
    trap - EXIT
    cd "$project" || exit 1
    if (( rc )); then
        for log in var/log/{exception,system}.log; do
            [[ ! -f "$log" ]] || grep -E 'CRITICAL|ERROR|Fatal error|Uncaught' "$log" | cut -c1-500 | tail -10 || true
        done
    fi
    ddev delete --omit-snapshot -y "$name" || rc=1
    exit "$rc"
}
trap cleanup EXIT
ddev config --project-type=magento2 --php-version=8.4 --docroot=pub --project-name="$name" --disable-settings-management --performance-mode=none
ddev add-on get ddev/ddev-opensearch --version 2.2.2
cat > .ddev/docker-compose.override.yaml <<'YAML'
services:
  web:
    build:
      args:
        MAGELENS_TEST_OVERRIDE: "preserve"
YAML
ddev start -y
version=$(awk -F'"' '/^MAGEOS_VERSION:/ {print $2}' "$root/compose/dependencies.yaml")
ddev composer create-project --no-install --no-interaction --no-progress --prefer-dist --repository=https://repo.mage-os.org/ "mage-os/project-community-edition:$version" .
ddev exec bash -s < "$root/compose/docker/php/configure-composer-advisories.sh"
ddev composer install --no-interaction --no-progress --prefer-dist
module=app/code/Vitalii/TodoList
mkdir -p "$module/$specs"
cp -R "$root/tests/fixtures/todo/module/." "$module/"
cp "$spec" "$module/$specs/"
url=$(ddev exec printenv DDEV_PRIMARY_URL)/
run_php() { ddev exec "$(printf '%q ' "$@")"; }
run_php php bin/magento setup:install --base-url="$url" --base-url-secure="$url" --use-secure=1 --use-secure-admin=1 \
    --db-host=db --db-name=db --db-user=db --db-password=db --backend-frontname=admin \
    --language=en_US --currency=USD --timezone=UTC --use-rewrites=1 --search-engine=opensearch --opensearch-host=opensearch --no-interaction
run_php php bin/magento deploy:mode:set developer
run_php php bin/magento cache:disable full_page block_html
for key in dev/js/merge_files dev/js/minify_files dev/js/enable_js_bundling dev/template/minify_html dev/css/minify_files dev/css/merge_css_files dev/static/sign; do
    run_php php bin/magento config:set "$key" 0
done
run_php php bin/magento indexer:reindex
run_php php bin/magento cache:clean
check_store() {
    run_php curl -kfSs "$url" > /dev/null || return 1
    run_php curl -kfSs "${url}todo/" > "$evidence/page.html" && grep -Fq 'Tasks for today' "$evidence/page.html"
}
snapshot() {
    docker inspect --format '{{.Image}} {{.Config.Image}}' "ddev-$name-web"
    # DDEV recreates containers on every start; the database lives in this volume.
    docker volume inspect --format '{{.Name}} {{.CreatedAt}}' "$name-mariadb"
    run_php mysql -N -e 'CHECKSUM TABLE core_config_data, store, url_rewrite'
    # Every path and file of the store except what Magento and DDEV regenerate at runtime.
    local runtime=(\( -path ./var -o -path ./generated -o -path ./pub/static -o -path ./pub/media -o -path ./.ddev \) -prune -o)
    find . "${runtime[@]}" -print | sort
    find . "${runtime[@]}" -type f -print0 | sort -z | xargs -0 sha256sum
    sha256sum .ddev/config.yaml .ddev/docker-compose.override.yaml
    find .ddev -name '*magelens*' | sort
    for directory in var/view_preprocessed pub/static; do
        if [[ -d $directory ]]; then echo "$directory present"; else echo "$directory absent"; fi
    done
}
kill_tree() {
    local child
    # Freeze each parent before enumerating its children so killing a child
    # cannot wake the parent and launch more work during the interruption.
    kill -STOP "$1" 2>/dev/null || return 0
    for child in $(pgrep -P "$1"); do kill_tree "$child"; done
    kill -9 "$1" 2>/dev/null || true
}
check_store
snapshot > "$evidence/before"
# Losing the launcher leaves its coverage child alive and recovery must refuse.
session="$root/compose/.runtime/ddev-session"
"$root/compose/bin/ddev-coverage" "$project" ${options[@]+"${options[@]}"} &
pid=$!
until [[ -e "$root/compose/coverage/.active-run" ]]; do kill -0 "$pid"; sleep 1; done
read -r coverage_pid _ < "$session/coverage.pid"
kill -STOP "$coverage_pid"
kill -9 "$pid"
wait "$pid" || true
if "$root/compose/bin/ddev-coverage" "$project" --restore > "$evidence/active.log" 2>&1; then
    kill_tree "$coverage_pid"
    echo 'Restore unexpectedly accepted a live coverage process.' >&2
    exit 1
fi
kill_tree "$coverage_pid"
grep -Fq 'Coverage is still running.' "$evidence/active.log"
[[ -f "$root/compose/coverage/.active-run" && -e "$session" ]]
"$root/compose/bin/ddev-coverage" "$project" --restore
[[ ! -e "$root/compose/coverage/.active-run" && ! -e "$root/compose/.runtime/workflow.lock" && ! -e "$session" ]]
snapshot > "$evidence/after-restore"
diff -u "$evidence/before" "$evidence/after-restore"
check_store
# A failing suite still publishes its report, exits non-zero and leaves the store unchanged.
sed 's/Tasks for today/Text that the page never shows/' "$spec" > "$module/$specs/$failing"
[[ -z $download ]] || cp "$download" "$module/$specs/"
if "$root/compose/bin/ddev-coverage" "$project" ${options[@]+"${options[@]}"}; then
    echo 'A failing suite was reported as passing.' >&2
    exit 1
fi
rm "$module/$specs/$failing"
[[ -z $download ]] || rm "$module/$specs/${download##*/}"
node -e 'const r = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
    if (r.totalFailed !== 1 || r.totalPassed !== Number(process.argv[2])) process.exit(1);' "$root/compose/coverage/$runner-results.json" "$passing"
[[ -s "$root/compose/coverage/index.html" ]]
if [[ $runner == cypress ]]; then
    [[ -n $(find "$root/compose/cypress/screenshots" -name '*.png' -print -quit) ]]
fi
snapshot > "$evidence/after-failure"
diff -u "$evidence/before" "$evidence/after-failure"
check_store
"$root/compose/bin/ddev-coverage" "$project" ${options[@]+"${options[@]}"}
snapshot > "$evidence/after"
diff -u "$evidence/before" "$evidence/after"
[[ -z $(docker ps -aq --filter "name=^ddev-$name-runner\$") ]]
check_store
cd "$root/compose"
node "$root/tests/warden/verify.cjs" "$project/$module" "$runner"
