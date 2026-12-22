#!/usr/bin/env bash
# Copyright (c)  MageLens
# SPDX-License-Identifier: Elastic-2.0
# License: see LICENSE in the repository root.

# Only the disposable Blog installation used by the native XML proofs.
set -euo pipefail
[[ -f .runtime/compose-project-name && $(cat .runtime/compose-project-name) == magelens-e2e-* ]]
path=application_blog/display/heading
row="scope = 'default' AND scope_id = 0 AND path = '$path'"
sql() { ./bin/application-compose exec -T db mariadb --user=magento --password=magento magento --batch --skip-column-names --execute "$1"; }
php_tool() { ./bin/application-compose exec -T phpfpm php "/application/docker/php/$1.php" "${@:2}"; }
magento() { ./bin/application-compose exec -T phpfpm php bin/magento "$@" > /dev/null; }
env_file=src/app/etc/env.php
[[ $(sql "SELECT COUNT(*) FROM core_config_data WHERE path = '$path'") == 0 ]]
./bin/application-compose exec -T phpfpm php -r '
    foreach (["config", "env"] as $file) {
        $config = require "app/etc/$file.php";
        if (array_key_exists("heading", $config["system"]["default"]["application_blog"]["display"] ?? [])) exit(1);
    }
'
backup=$(mktemp -d .runtime/config-proof.XXXXXX)
cp "$env_file" "$backup/original"
restore_deployment() {
    cp "$backup/original" "$env_file" && magento app:config:import --no-interaction && cmp -s "$backup/original" "$env_file"
}
cleanup() {
    local result=$?
    php_tool collection stop || result=1
    restore_deployment || result=1
    sql "DELETE FROM core_config_data WHERE $row" || result=1
    magento cache:clean config || result=1
    if [[ -f "$backup/controller" ]]; then cp "$backup/controller" "$controller" || result=1; fi
    rm -rf -- "$backup" || result=1
    find coverage -mindepth 1 -maxdepth 1 -exec rm -rf -- {} + || result=1
    exit "$result"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

# Fixture commands are unmeasured. The cart also exercises the layout hooks required by the XML report.
observe() {
    ./bin/application-compose exec -T -e TOKEN="$token" phpfpm bash -c '
        set -euo pipefail
        shop=$(bash /application/docker/php/base-url.sh --print)
        body=$(curl --fail --silent --show-error --insecure --header "X-Application-Coverage: $TOKEN" \
            "${shop%/}/blog/index/configuration?case=default-read")
        [[ "$body" == *"\"heading\":\"Journal\""* ]]
        curl --fail --silent --show-error --insecure --header "X-Application-Coverage: $TOKEN" \
            --output /dev/null "${shop%/}/checkout/cart/"
    '
    printf '{"tool":"magento","args":["module:status","Application_Blog"],"timeout":60000,"run":"%s"}\n' "$token" \
        | php_tool cli-command magento | ./bin/runner node -e '
            const result = JSON.parse(require("node:fs").readFileSync(0));
            if (result.code !== 0 || !result.stdout.includes("Application_Blog")) process.exit(1);
        '
}

reject() {
    local expected=$1 message status=0
    shift
    message=$("$@" 2>&1) || status=$?
    if (( status == 0 )); then
        printf 'Unexpectedly accepted %s\n' "$scenario" >&2
        exit 1
    fi
    if [[ $1 == php_tool ]]; then [[ $status == 65 ]]; fi
    [[ "$message" == *"$expected"* && "$message" != *Journal* ]] || {
        printf 'Missing or unsafe diagnostic for %s (expected %s)\n' "$scenario" "$expected" >&2
        exit 1
    }
}

php_tool theme-scope > .runtime/active-themes.json
for scenario in control existing restored added removed locked unlocked source; do
    echo "Checking configuration finalization: $scenario"
    sql "DELETE FROM core_config_data WHERE $row"
    if [[ $scenario == existing || $scenario == restored ]]; then magento config:set "$path" Journal; fi
    magento cache:clean config
    ./bin/runner node bin/prepare.cjs --theme-roots .runtime/active-themes.json
    php_tool xml-manifest
    php_tool manifest
    php_tool collection start
    token=$(cat coverage/.active-run)
    case "$scenario" in
        added|removed) magento config:set "$path" Journal ;;
        locked|unlocked)
            magento config:set --lock-env "$path" Journal
            magento app:config:import --no-interaction
            if cmp -s "$backup/original" "$env_file"; then exit 1; fi ;;
        restored)
            original=$(sql "SELECT config_id FROM core_config_data WHERE $row")
            magento config:set "$path" Temporary
            [[ $(sql "SELECT COUNT(*) FROM core_config_data WHERE $row AND value = 'Temporary'") == 1 ]]
            sql "DELETE FROM core_config_data WHERE $row"
            magento config:set "$path" Journal
            [[ -n "$original" && $(sql "SELECT config_id FROM core_config_data WHERE $row") != "$original" ]] ;;
    esac
    magento cache:clean config
    observe
    case "$scenario" in
        removed) sql "DELETE FROM core_config_data WHERE $row" ;;
        unlocked) restore_deployment ;;
        source)
            controller=.runtime/app/code/Application/Blog/Controller/Index/Configuration.php
            cp "$controller" "$backup/controller"
            printf '\n' >> "$controller" ;;
    esac
    php_tool collection stop
    if [[ $scenario == locked || $scenario == source ]]; then
        expected='source tree'
        if [[ $scenario == locked ]]; then expected=app/etc/env.php; fi
        reject "$expected" php_tool report
        [[ ! -e coverage/php/coverage-summary.json ]]
        if [[ $scenario == locked ]]; then
            reject "$expected" php_tool xml-manifest check
            restore_deployment
        fi
    elif [[ $scenario == added ]]; then
        php_tool report
        expected="database override added default/0 $path"
        reject "$expected" php_tool xml-manifest check
    else
        php_tool report
        php_tool xml-manifest check
        ./bin/runner node bin/report-xml.cjs
    fi
    if [[ $scenario == locked || $scenario == source || $scenario == added ]]; then
        reject "$expected" ./bin/runner node bin/report-xml.cjs
        reject "$expected" ./bin/runner node bin/finalize.cjs
        reject "$expected" ./bin/runner node bin/check-coverage-inputs.cjs coverage
        [[ ! -e coverage/xml/coverage.json && ! -e coverage/summary.json ]]
    fi
    ./bin/runner node tests/verify-config-drift.cjs "$scenario" "$backup"
done
