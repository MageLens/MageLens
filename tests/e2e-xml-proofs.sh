#!/usr/bin/env bash
# Copyright (c)  MageLens
# SPDX-License-Identifier: Elastic-2.0
# License: see LICENSE in the repository root.

# Native XML proof entry points and their helpers live alongside the host tests.
stage_xml_proofs() {
    cp "$TESTS_ROOT"/xml-*.php "$1/"
    cp "$TESTS_ROOT/project-root.php" "$1/"
}

xml_proof() {
    local script=$1
    shift
    ./bin/application-compose exec -T -e MAGELENS_XML_HOOKS=/application/docker/php/xml-hooks.php phpfpm \
        php "/application/docker/php/e2e/$script" "$@"
}

layout_proof() {
    local name=$1
    shift
    ./bin/application-compose exec -T -e MAGELENS_XML_HOOKS=/application/docker/php/xml-hooks.php phpfpm \
        php -d auto_prepend_file=/application/docker/php/e2e/xml-layout-early-hooks.php \
        "/application/docker/php/e2e/xml-layout-$name-proof.php" "$@"
}

layout_cases() {
    local name=$1 variant
    shift
    for variant in "$@"; do layout_proof "$name" "$variant"; done
}

prove_blog_controllers() {
    local action
    for action in index view; do
        xml_proof xml-layout-blog-constructor-proof.php "$action" "$@" --without-collector
        layout_proof blog-constructor "$action" "$@"
    done
}

prove_stock_admin_layout() (
    local artifacts=$1
    cleanup_stock_admin() {
        local result=$?
        ./bin/application-compose exec -T phpfpm php /application/docker/php/collection.php stop || result=1
        exit "$result"
    }
    trap cleanup_stock_admin EXIT
    ./bin/application-compose exec -T phpfpm php bin/magento cache:clean config
    ./bin/application-compose exec -T phpfpm php /application/docker/php/theme-scope.php > .runtime/active-themes.json
    ./bin/runner node bin/prepare.cjs --theme-roots .runtime/active-themes.json
    ./bin/application-compose exec -T phpfpm php /application/docker/php/xml-manifest.php
    ./bin/application-compose exec -T phpfpm php /application/docker/php/manifest.php
    ./bin/application-compose exec -T phpfpm php /application/docker/php/collection.php start
    ./bin/application-compose exec -T -e MAGELENS_ROUTING_COLLECT=1 runner \
        node --test --test-name-pattern='Blog Admin route' tests/verify-routing-native.cjs
    ./bin/application-compose exec -T phpfpm php /application/docker/php/collection.php stop
    ./bin/application-compose exec -T phpfpm php /application/docker/php/xml-manifest.php check
    ./bin/runner node bin/report-xml.cjs
    cp coverage/xml/coverage.json "$artifacts/stock-admin-xml.json"
    ./bin/runner node tests/verify-layout-admin.cjs coverage/xml/coverage.json adminhtml/MageOS/m137-admin-theme
    # The following native proofs install their own collector manifests.
    find coverage -mindepth 1 -maxdepth 1 -exec rm -rf -- {} +
)

# A request whose XML collection fails must not lose its PHP coverage (#139).
# A theme selection write still fails XML collection because it also decides
# layout and source scope. The fixture writes it for a store ID that does not
# exist, so the shop and the deployment stay unchanged. The XML report still
# refuses the run.
prove_xml_failure_keeps_php_coverage() (
    local token report
    sql() { ./bin/application-compose exec -T db mariadb --user=magento --password=magento magento --batch --skip-column-names --execute "$1"; }
    local row="scope = 'stores' AND scope_id = 999999 AND path = 'design/theme/theme_id'"
    cleanup_xml_failure() {
        local result=$?
        ./bin/application-compose exec -T phpfpm php /application/docker/php/collection.php stop || result=1
        sql "DELETE FROM core_config_data WHERE $row" || result=1
        ./bin/application-compose exec -T phpfpm php bin/magento cache:clean config || result=1
        find coverage -mindepth 1 -maxdepth 1 -exec rm -rf -- {} + || result=1
        exit "$result"
    }
    [[ "$(sql "SELECT COUNT(*) FROM store WHERE store_id = 999999") $(sql "SELECT COUNT(*) FROM core_config_data WHERE $row")" == '0 0' ]]
    trap cleanup_xml_failure EXIT
    ./bin/application-compose exec -T phpfpm php bin/magento cache:clean config
    ./bin/application-compose exec -T phpfpm php /application/docker/php/theme-scope.php > .runtime/active-themes.json
    ./bin/runner node bin/prepare.cjs --theme-roots .runtime/active-themes.json
    ./bin/application-compose exec -T phpfpm php /application/docker/php/xml-manifest.php
    ./bin/application-compose exec -T phpfpm php /application/docker/php/manifest.php
    ./bin/application-compose exec -T phpfpm php /application/docker/php/collection.php start
    token=$(cat coverage/.active-run)
    request_case() {
        ./bin/application-compose exec -T -e TOKEN="$token" -e CASE="$1" -e EXPECTED="$2" phpfpm bash -c '
            set -euo pipefail
            shop=$(bash /application/docker/php/base-url.sh --print)
            body=$(curl --fail --silent --show-error --insecure --header "X-Application-Coverage: $TOKEN" \
                "${shop%/}/blog/index/configuration?case=$CASE")
            [[ "$body" == *"$EXPECTED"* ]] || { printf "Unexpected configuration response: %s\n" "$body" >&2; exit 1; }
        '
    }
    # Control: the unchanged XML value is collected without a failure.
    request_case default-read '"heading":"Journal"'
    # A fixture writes the theme selection during collection.
    request_case theme-write '"theme":"written"'
    ./bin/application-compose exec -T phpfpm php /application/docker/php/collection.php stop
    ./bin/application-compose exec -T -e TOKEN="$token" phpfpm bash -c '
        set -euo pipefail
        cd "/coverage/raw/php/$TOKEN"
        trap '\''printf "Unexpected raw PHP records:\n" >&2; ls -1 >&2'\'' ERR
        failed=(*.xml-error)
        # The control request and the theme write each keep a PHP record; only the write failed XML.
        records=(*.json)
        [[ ${#records[@]} == 2 && ${#failed[@]} == 1 && -f "${failed[0]}" ]]
        record=${failed[0]%.xml-error}
        grep -qF "Configuration changed during collection" "$record.xml-error"
        [[ -s "$record.pcov" && -s "$record.json" ]]
        ! compgen -G "*.error" > /dev/null
    '
    report=$(./bin/application-compose exec -T phpfpm php /application/docker/php/report.php 2>&1) || { printf '%s\n' "$report" >&2; return 1; }
    grep -qF 'XML collection failed: 1 failed request records: Configuration changed during collection' <<< "$report" \
        || { printf 'Unexpected PHP report output:\n%s\n' "$report" >&2; return 1; }
    if report=$(./bin/runner node bin/report-xml.cjs 2>&1); then
        printf 'The XML report accepted a run with failed XML collection.\n' >&2
        return 1
    fi
    grep -qF 'Failed XML collection.' <<< "$report"
    printf 'Verified that a request with failed XML collection keeps its PHP coverage and the XML report refuses the run.\n'
)

# A test that stores a new value for an XML-owned path during collection
# changes the stored rows. The read is recorded as changed with a fixed reason;
# a read after the test restored the value earns XML coverage again. Finalization
# refuses a run that leaves the change stored, and the XML report is published
# once the value is restored (#139).
prove_changed_value_is_unmeasured() (
    local path=application_blog/display/heading token
    sql() { ./bin/application-compose exec -T db mariadb --user=magento --password=magento magento --batch --skip-column-names --execute "$1"; }
    cleanup_changed_value() {
        local result=$?
        ./bin/application-compose exec -T phpfpm php /application/docker/php/collection.php stop || result=1
        sql "DELETE FROM core_config_data WHERE scope = 'default' AND scope_id = 0 AND path = '$path'" || result=1
        ./bin/application-compose exec -T phpfpm php bin/magento cache:clean config || result=1
        find coverage -mindepth 1 -maxdepth 1 -exec rm -rf -- {} + || result=1
        exit "$result"
    }
    [[ "$(sql "SELECT COUNT(*) FROM core_config_data WHERE path = '$path'")" == 0 ]]
    trap cleanup_changed_value EXIT
    ./bin/application-compose exec -T phpfpm php bin/magento cache:clean config
    ./bin/application-compose exec -T phpfpm php /application/docker/php/theme-scope.php > .runtime/active-themes.json
    ./bin/runner node bin/prepare.cjs --theme-roots .runtime/active-themes.json
    ./bin/application-compose exec -T phpfpm php /application/docker/php/xml-manifest.php
    ./bin/application-compose exec -T phpfpm php /application/docker/php/manifest.php
    ./bin/application-compose exec -T phpfpm php /application/docker/php/collection.php start
    token=$(cat coverage/.active-run)
    # A fixture stores a new value after the run recorded its XML provenance.
    sql "INSERT INTO core_config_data (scope, scope_id, path, value) VALUES ('default', 0, '$path', 'Changed by a fixture')"
    ./bin/application-compose exec -T phpfpm php bin/magento cache:clean config
    ./bin/application-compose exec -T -e TOKEN="$token" phpfpm bash -c '
        set -euo pipefail
        shop=$(bash /application/docker/php/base-url.sh --print)
        body=$(curl --fail --silent --show-error --insecure --header "X-Application-Coverage: $TOKEN" \
            "${shop%/}/blog/index/configuration?case=default-read")
        [[ "$body" == *"\"heading\":\"Changed by a fixture\""* ]]
    '
    # Fill the native cache from an equal database override, then remove the row without refreshing it.
    sql "UPDATE core_config_data SET value = 'Journal' WHERE scope = 'default' AND scope_id = 0 AND path = '$path'"
    ./bin/application-compose exec -T phpfpm php bin/magento cache:clean config
    read_heading() {
        ./bin/application-compose exec -T -e TOKEN="$token" phpfpm bash -c '
            set -euo pipefail
            shop=$(bash /application/docker/php/base-url.sh --print)
            body=$(curl --fail --silent --show-error --insecure --header "X-Application-Coverage: $TOKEN" \
                "${shop%/}/blog/index/configuration?case=default-read")
            [[ "$body" == *"\"heading\":\"Journal\""* ]]
        '
    }
    read_heading
    sql "DELETE FROM core_config_data WHERE scope = 'default' AND scope_id = 0 AND path = '$path'"
    read_heading
    ./bin/application-compose exec -T phpfpm php bin/magento cache:clean config
    ./bin/application-compose exec -T -e TOKEN="$token" phpfpm bash -c '
        set -euo pipefail
        shop=$(bash /application/docker/php/base-url.sh --print)
        body=$(curl --fail --silent --show-error --insecure --header "X-Application-Coverage: $TOKEN" \
            "${shop%/}/blog/index/configuration?case=default-read")
        [[ "$body" == *"\"heading\":"* && "$body" != *"Changed by a fixture"* ]]
        # Control: a rendered, uncached page gives the XML report its layout hook evidence.
        curl --fail --silent --show-error --insecure --output /dev/null --header "X-Application-Coverage: $TOKEN" "${shop%/}/checkout/cart/"
    '
    ./bin/application-compose exec -T phpfpm php /application/docker/php/collection.php stop
    ./bin/application-compose exec -T -e TOKEN="$token" phpfpm bash -c '
        set -euo pipefail
        cd "/coverage/raw/php/$TOKEN"
        trap '\''printf "Unexpected raw PHP records:\n" >&2; ls -1 >&2'\'' ERR
        records=(*.json)
        [[ ${#records[@]} == 5 ]]
        for record in "${records[@]}"; do [[ -s "${record%.json}.pcov" ]]; done
        ! compgen -G "*.error" > /dev/null
        ! compgen -G "*.xml-error" > /dev/null
        # Both stored overrides are changed reads. The still-cached equal value earns no XML hit.
        php -r '\''$records = array_map(static fn($file) => json_decode(file_get_contents($file), true, flags: JSON_THROW_ON_ERROR)["xml"], array_slice($argv, 1));
            $path = "application_blog/display/heading";
            $read = ["path" => $path, "scope" => ["type" => "default", "code" => ""]];
            $manifest = json_decode(file_get_contents("/coverage/xml-manifest.json"), true, flags: JSON_THROW_ON_ERROR);
            $id = $manifest["origins"]["default/$path"];
            $changed = array_filter($records, static fn($record) => ($record["changedValues"] ?? []) === [$read]);
            $cached = array_filter($records, static fn($record) => in_array($read, $record["cacheReads"] ?? [], true));
            if (count($changed) !== 2 || count($cached) !== 1) exit(1);
            foreach (reset($cached)["events"] as $event) {
                if ($event["id"] === $id && $event["type"] === "config-read") exit(1);
            }'\'' "${records[@]}"
    '
    ./bin/application-compose exec -T phpfpm php /application/docker/php/report.php
    # A run that leaves a changed row stored is refused.
    sql "INSERT INTO core_config_data (scope, scope_id, path, value) VALUES ('default', 0, '$path', 'Changed by a fixture')"
    if check=$(./bin/application-compose exec -T phpfpm php /application/docker/php/xml-manifest.php check 2>&1); then
        printf 'Finalization accepted a configuration value left changed after collection.\n' >&2
        return 1
    fi
    grep -qF 'XML configuration, scope or provenance changed during collection' <<< "$check" \
        || { printf 'Unexpected finalization output:\n%s\n' "$check" >&2; return 1; }
    sql "DELETE FROM core_config_data WHERE scope = 'default' AND scope_id = 0 AND path = '$path'"
    ./bin/application-compose exec -T phpfpm php /application/docker/php/xml-manifest.php check
    ./bin/runner node bin/report-xml.cjs > /dev/null
    ./bin/runner node -e '
        const assert = require("node:assert/strict");
        const report = JSON.parse(require("node:fs").readFileSync("coverage/xml/coverage.json", "utf8"));
        const declarations = report.files.flatMap(file => file.declarations);
        const heading = declarations.find(item => item.family === "config" && item.path === "application_blog/display/heading"
            && item.declaredScope.type === "default");
        // The read after the restore earns coverage; the read while changed stays a warning.
        assert.equal(heading?.state, "covered");
        assert.match(heading.reason, /changed during collection/);
        assert.match(heading.reason, /without confirmed XML provenance/);
        assert.ok(report.warnings.some(warning => warning.declaration === heading.id && warning.reason === heading.reason));
        // The default value changed: the journal website and store declarations did not supply it.
        for (const scope of ["websites", "stores"]) {
            const other = declarations.find(item => item.family === "config" && item.path === "application_blog/display/heading"
                && item.declaredScope.type === scope);
            assert.ok(other, `No ${scope} heading declaration`);
            assert.doesNotMatch(other.reason || "", /changed during collection/);
        }
        const unused = declarations.find(item => item.family === "config" && item.path === "application_blog/display/unused");
        assert.equal(unused?.state, "uncovered");
    '
    printf 'Verified that a configuration value changed and restored during collection is unmeasured only while changed, and that finalization refuses an unrestored change.\n'
)

# A store view created during collection is not in the run-start manifest.
# Its configuration reads are unmeasured with a fixed reason; the request
# keeps its XML record and the XML report is published (#139).
prove_added_store_is_unmeasured() (
    local code=magelens_added_store token report id
    sql() { ./bin/application-compose exec -T db mariadb --user=magento --password=magento magento --batch --skip-column-names --execute "$1"; }
    cleanup_added_store() {
        local result=$?
        ./bin/application-compose exec -T phpfpm php /application/docker/php/collection.php stop || result=1
        sql "DELETE FROM store WHERE code = '$code'" || result=1
        ./bin/application-compose exec -T phpfpm php bin/magento cache:clean config || result=1
        find coverage -mindepth 1 -maxdepth 1 -exec rm -rf -- {} + || result=1
        exit "$result"
    }
    [[ "$(sql "SELECT COUNT(*) FROM store WHERE code = '$code'")" == 0 ]]
    trap cleanup_added_store EXIT
    ./bin/application-compose exec -T phpfpm php bin/magento cache:clean config
    ./bin/application-compose exec -T phpfpm php /application/docker/php/theme-scope.php > .runtime/active-themes.json
    ./bin/runner node bin/prepare.cjs --theme-roots .runtime/active-themes.json
    ./bin/application-compose exec -T phpfpm php /application/docker/php/xml-manifest.php
    ./bin/application-compose exec -T phpfpm php /application/docker/php/manifest.php
    ./bin/application-compose exec -T phpfpm php /application/docker/php/collection.php start
    token=$(cat coverage/.active-run)
    # A fixture creates the store view after the run recorded its scopes.
    sql "INSERT INTO store (code, website_id, group_id, name, sort_order, is_active) SELECT '$code', website_id, group_id, 'Added during collection', 0, 1 FROM store WHERE store_id = (SELECT MIN(store_id) FROM store WHERE store_id > 0)"
    id=$(sql "SELECT store_id FROM store WHERE code = '$code'")
    [[ "$id" =~ ^[0-9]+$ ]]
    website=$(sql "SELECT website.code FROM store JOIN store_website website ON website.website_id = store.website_id WHERE store.code = '$code'")
    [[ -n "$website" && "$website" != journal_website ]]
    ./bin/application-compose exec -T phpfpm php bin/magento cache:clean config
    # The case reads the tracked heading by store code, numeric ID, store object and current store.
    ./bin/application-compose exec -T -e TOKEN="$token" phpfpm bash -c '
        set -euo pipefail
        shop=$(bash /application/docker/php/base-url.sh --print)
        body=$(curl --fail --silent --show-error --insecure --header "X-Application-Coverage: $TOKEN" \
            "${shop%/}/blog/index/configuration?case=added-store-read")
        # Code, numeric ID, store object and current store must resolve to one non-empty value.
        php -r '\''$r = json_decode($argv[1], true, flags: JSON_THROW_ON_ERROR);
            exit(is_string($r["heading"] ?? null) && $r["heading"] !== "" && ($r["numeric"] ?? null) === $r["heading"]
                && ($r["object"] ?? null) === $r["heading"] && ($r["current"] ?? null) === $r["heading"] ? 0 : 1);'\'' "$body"
        # Control: a rendered, uncached page gives the XML report its layout hook evidence.
        curl --fail --silent --show-error --insecure --output /dev/null --header "X-Application-Coverage: $TOKEN" "${shop%/}/checkout/cart/"
    '
    ./bin/application-compose exec -T phpfpm php /application/docker/php/collection.php stop
    ./bin/application-compose exec -T -e TOKEN="$token" -e CODE="$code" -e WEBSITE="$website" phpfpm bash -c '
        set -euo pipefail
        cd "/coverage/raw/php/$TOKEN"
        trap '\''printf "Unexpected raw PHP records:\n" >&2; ls -1 >&2'\'' ERR
        records=(*.json)
        [[ ${#records[@]} == 2 && -s "${records[0]%.json}.pcov" && -s "${records[1]%.json}.pcov" ]]
        if compgen -G "*.error" > /dev/null || compgen -G "*.xml-error" > /dev/null; then
            printf "An added-store request failed coverage collection.\n" >&2
            exit 1
        fi
        # Magento resolves the code, ID, object and current-store reads to one native read by store code.
        # Only the added-store request records added scopes, with its website.
        php -r '\''$added = array_map(static fn($file) => json_decode(file_get_contents($file), true, flags: JSON_THROW_ON_ERROR)["xml"]["addedScopes"] ?? null, array_slice($argv, 1));
            sort($added);
            exit($added === [null, [["path" => "application_blog/display/heading",
                "scope" => ["type" => "stores", "code" => getenv("CODE"), "website" => getenv("WEBSITE")]]]] ? 0 : 1);'\'' "${records[@]}"
    '
    ./bin/application-compose exec -T phpfpm php /application/docker/php/report.php
    # The store is still there: finalization accepts it, as in a normal run.
    ./bin/application-compose exec -T phpfpm php /application/docker/php/xml-manifest.php check
    ./bin/runner node bin/report-xml.cjs > /dev/null
    ./bin/runner node -e '
        const assert = require("node:assert/strict");
        const report = JSON.parse(require("node:fs").readFileSync("coverage/xml/coverage.json", "utf8"));
        const declarations = report.files.flatMap(file => file.declarations);
        const heading = declarations.find(item => item.family === "config" && item.path === "application_blog/display/heading"
            && item.declaredScope.type === "default");
        assert.equal(heading?.state, "unmeasured");
        assert.match(heading.reason, /not present when collection started/);
        assert.ok(report.warnings.some(warning => warning.declaration === heading.id && warning.reason === heading.reason));
        // The new store is not in the journal website: the journal website and store declarations cannot supply its value.
        for (const scope of ["websites", "stores"]) {
            const other = declarations.find(item => item.family === "config" && item.path === "application_blog/display/heading"
                && item.declaredScope.type === scope);
            assert.ok(other, `No ${scope} heading declaration`);
            assert.doesNotMatch(other.reason || "", /not present when collection started/);
        }
        const unused = declarations.find(item => item.family === "config" && item.path === "application_blog/display/unused");
        assert.equal(unused?.state, "uncovered");
    '
    printf 'Verified that configuration reads in a store view added during collection are unmeasured and the XML report is published.\n'
)

run_xml_proofs() {
    local theme=$1 platform=$2 mode=$3
    mkdir -p coverage
    xml_proof xml-inventory-proof.php /var/www/html/vendor
    xml_proof xml-admin-navigation.test.php /var/www/html/vendor /source
    xml_proof xml-admin-navigation-acl-proof.php --without-collector
    xml_proof xml-admin-navigation-acl-proof.php
    xml_proof xml-layout-scope-bootstrap-proof.php
    local assets_without assets_with renderer
    for renderer in '' --custom-emission; do
        assets_without=$(layout_proof asset-passivity --without-collector ${renderer:+"$renderer"})
        assets_with=$(layout_proof asset-passivity ${renderer:+"$renderer"})
        if [[ "$assets_without" != "$assets_with" ]]; then
            diff -u <(printf '%s\n' "$assets_without") <(printf '%s\n' "$assets_with")
            return 1
        fi
    done
    printf 'Verified identical native asset output and getter calls with collection off and on.\n'
    layout_cases equal-mutation block offset-set offset-unset-restore
    xml_proof xml-layout-cache-scope.test.php

    for internal_bridge_mode in early late-closure late-property limit callback-error; do
        xml_proof xml-layout-internal-bridge.test.php "$internal_bridge_mode"
    done
    for internal_closure_mode in --without-collector ''; do
        xml_proof xml-internal-closure-hooks.test.php "$internal_closure_mode"
    done
    for internal_property_mode in --without-collector '' --late-registration; do
        xml_proof xml-internal-property-hooks.test.php "$internal_property_mode"
    done
    xml_proof xml-observers.test.php
    xml_proof xml-plugins.test.php
    for di_usage_case in proof collector collector-stale collector-gaps; do
        xml_proof xml-di-usage-hook-proof.php /var/www/html/vendor "$di_usage_case"
    done
    xml_proof xml-compiled-di-hook-proof.php
    for preference_case in cold warm indexer stale-removed stale-retained stale-mutation broken-hook; do
        xml_proof xml-preferences.test.php /var/www/html/vendor "$preference_case"
    done
    if [[ "$platform" == mageos ]]; then
        xml_proof xml-plugins.test.php inline
        xml_proof xml-plugins.test.php inline stale-inline
    fi
    xml_proof xml-layout-bounds.test.php
    xml_proof xml-config-added-scope.test.php
    xml_proof xml-config-changed-value.test.php
    for registry_case in native missing-import missing-attribute missing-cdata stale limit; do
        xml_proof xml-layout-registry-hook-proof.php "$registry_case"
    done
    for ui_case in native custom-parser; do
        layout_proof ui-hook "$ui_case" --without-collector
    done
    layout_cases ui-hook native custom-parser missing-factory missing-key missing-decision missing-dynamic-key missing-dynamic-decision missing-magic dynamic-limit
    reader_cases=(native fallback plugin parser reader missing-reader)
    if [[ "$platform" == mageos ]]; then reader_cases+=(compiled-fallback compiled-plugin); fi
    layout_cases reader-hook "${reader_cases[@]}"
    merge_cases=(native theme-getter theme-context theme-context-limit missing-theme-area missing-theme-path unused-parser exposed reset document-limit string-plugin xml-plugin parser-plugin late-parser-plugin string-no-parent xml-no-parent package-no-parent opaque-update native-selection standard-selection-plugin selection-no-parent missing-string missing-document missing-package)
    if [[ "$platform" == mageos ]]; then merge_cases+=(compiled-selection); fi
    if [[ "$theme" == hyva ]]; then
        merge_cases+=(package-event package-event-disabled missing-event-manager missing-event-config missing-event-invoker missing-event-observer event-depth observer-depth)
    fi
    layout_cases merge-hook "${merge_cases[@]}"
    class_cases=(native native-production fallback factory object-manager manager-restore factory-fallback factory-plugin generator-plugin around no-parent missing-factory missing-creation missing-wrapper missing-creation-pre missing-creation-post missing-manager missing-manager-pre missing-manager-post manager-depth registration-limit missing-registration missing-block-process missing-render-path)
    if [[ "$platform" == mageos ]]; then class_cases+=(compiled-fallback compiled-generator-plugin compiled-factory-plugin compiled-around); fi
    layout_cases class-hook "${class_cases[@]}"
    for lazy_factory_mode in '' --lazy-manager --lazy-generator; do
        layout_proof factory-lazy "$lazy_factory_mode" --without-collector
        layout_proof factory-lazy "$lazy_factory_mode"
    done
    layout_proof factory-lazy --receiver-limit
    layout_proof shared-hook
    layout_proof render-hook --without-collector
    layout_proof render-hook
    for reference_case in native equal-schedule custom-block-reader custom-container-reader; do
        layout_proof reference-hook "$reference_case" --without-collector
        layout_proof reference-hook "$reference_case"
    done
    layout_cases reference-hook missing-block-reader missing-container-reader missing-child-writer missing-child-parent missing-child-lookup
    for reference_case in missing-structure missing-generator missing-removal missing-child-schedule missing-child-helper; do
        for reference_half in "" -pre -post; do
            layout_proof reference-hook "$reference_case$reference_half"
        done
    done
    layout_cases reference-hook structure-depth removal-depth generator-depth schedule-depth placement-depth
    property_baseline="$(layout_proof property-hook --without-collector)"
    printf '%s\n' "$property_baseline"
    property_reads="$(printf '%s\n' "$property_baseline" | sed -n 's/^Native property reads: //p')"
    if [[ -z "$property_reads" ]]; then
        echo "Missing native property read baseline" >&2
        exit 1
    fi
    layout_proof property-hook --expected-reads "$property_reads"
    dependency_baseline="$(layout_proof dependency-hook --without-collector)"
    printf '%s\n' "$dependency_baseline"
    dependency_reads="$(printf '%s\n' "$dependency_baseline" | sed -n 's/^Native dependency reads: //p')"
    if [[ -z "$dependency_reads" ]]; then
        echo "Missing native dependency read baseline" >&2
        exit 1
    fi
    layout_proof dependency-hook --expected-reads "$dependency_reads"
    for move_storage in hooked-storage custom-getter; do
        move_baseline="$(layout_proof move-hook "$move_storage" --without-collector)"
        printf '%s\n' "$move_baseline"
        if [[ ! "$move_baseline" =~ Native\ move\ storage/getter\ reads:\ ([0-9]+) ]]; then
            echo "Missing native move storage baseline" >&2
            exit 1
        fi
        move_reads="${BASH_REMATCH[1]}"
        layout_proof move-hook "$move_storage" --expected-reads "$move_reads"
    done
    xml_proof xml-layout-move-lazy-proof.php --without-collector
    xml_proof xml-layout-move-lazy-proof.php
    layout_cases move-hook native programmatic same unchanged sibling-missing alias-fallback overridden missing-writer missing-order missing-execution missing-list missing-reader missing-reader-entry missing-reader-end missing-order-pre missing-order-post missing-execution-pre missing-execution-post missing-schedule-pre missing-schedule-post reader-depth execution-depth interpret-depth custom-structure
    if [[ "$platform" == mageos ]]; then
        layout_proof shared-hook unverified-scope
    fi
    for controller_asset_options in '--without-collector' '--without-collector --custom-url' '' '--custom-url' '--missing-url-pre' '--missing-url-post'; do
        read -r -a controller_asset_args <<< "$controller_asset_options"
        layout_proof controller-asset "${controller_asset_args[@]}"
    done
    layout_cases metadata-hook native missing-api missing-attribute missing-label missing-type depth
    for selection_area in frontend adminhtml; do
        for selection_case in native missing-getter; do
            layout_proof selection-hook "$selection_area" "$selection_case"
        done
    done
    if [[ "$platform" == mageos ]]; then
        for selection_case in standard missing-plugin missing-condition missing-lookup; do
            layout_proof selection-hook adminhtml "$selection_case"
        done
    fi
    template_cases=(native unmapped unmapped-first getter file resolver engine engine-inherited engine-inherited-fallback fallback resolver-fallback engine-fallback getter-plugin file-plugin resolver-plugin engine-plugin around engine-around custom-theme-plugin missing-getter missing-file missing-resolver missing-getter-pre missing-getter-post missing-theme-plugin missing-plugin-lookup missing-engine missing-engine-pre missing-engine-post missing-engine-wrapper missing-engine-pool resolution-depth rendering-depth before-plugin-depth)
    if [[ "$theme" == hyva ]]; then template_cases+=(missing-engine-plugin missing-engine-lookup); fi
    if [[ "$platform" == mageos ]]; then template_cases+=(compiled-fallback compiled-resolver-fallback compiled-engine-fallback compiled-getter-plugin compiled-file-plugin compiled-resolver-plugin compiled-engine-plugin compiled-around compiled-engine-around); fi
    layout_cases template-hook "${template_cases[@]}"
    layout_proof falsy-hook --without-collector
    layout_proof falsy-hook
    layout_proof falsy-hook --zero-class-only
    layout_proof magic-action --without-collector
    layout_proof magic-action
    layout_proof argument-groups --without-collector
    argument_group_selector_calls=6
    [[ "$platform" != mageos ]] || argument_group_selector_calls=12
    layout_proof argument-groups --custom-selector --without-collector --selector-calls "$argument_group_selector_calls"
    for argument_group_mode in '' --custom-selector --missing-group-pre --missing-group-post --missing-parser --group-depth --group-node-limit; do
        layout_proof argument-groups "$argument_group_mode" --selector-calls "$argument_group_selector_calls"
    done
    layout_proof argument-fields --first-layout --without-collector
    for first_layout_mode in '' --missing-dispatch-pre --missing-dispatch-post --missing-first-dispatch-pre --missing-first-dispatch-post; do
        layout_proof argument-fields --first-layout "$first_layout_mode"
    done
    for first_foreign_mode in --without-collector '' --missing-native-first-pre --missing-native-first-post; do
        layout_proof argument-fields --first-layout --foreign-lookup "$first_foreign_mode"
    done
    layout_proof argument-fields --without-collector
    layout_cases argument-fields '' --missing-dispatch-pre --missing-dispatch-post --custom-dispatch --alternate-discriminator --custom-forwarder
    layout_proof argument-fields --service-url --without-collector
    layout_proof argument-fields --service-url
    for modifier_mode in '' --custom-dispatch --alternate-discriminator --custom-forwarder --missing-modifier-pre --missing-modifier-post --missing-modifier-both; do
        layout_proof argument-fields --modifier-fields "$modifier_mode"
    done
    for nested_type_native in '' --custom-items; do
        layout_proof argument-fields --nested-types "$nested_type_native" --without-collector
    done
    for nested_type_mode in '' --custom-items --missing-items-pre --missing-items-post; do
        layout_proof argument-fields --nested-types "$nested_type_mode"
    done
    layout_proof template-value --without-collector
    layout_proof template-value
    layout_proof direct-template --without-collector
    layout_proof direct-template
    for direct_template in --reflection --closure; do
        layout_proof direct-template --without-collector "$direct_template"
        layout_proof direct-template "$direct_template"
    done
    for scoped_definition in '' --block-defined; do
        for scoped_field in template data; do
            for scoped_method in bind bindTo call; do
                for scoped_collection in --without-collector ''; do
                    layout_proof scoped-closure "$scoped_field" "$scoped_method" "$scoped_collection" "$scoped_definition"
                done
            done
        done
    done
    for scoped_missing in bind bindTo call; do
        layout_proof scoped-closure template bind --missing-hook "$scoped_missing"
    done
    for reflection_stage in '' --during-generation; do
        for reflection_method in setValue setRawValue setRawValueWithoutLazyInitialization; do
            for reflection_field in template data; do
                for reflection_failure in '' --failed; do
                    for reflection_collection in --without-collector ''; do
                        layout_proof reflection-write "$reflection_field" --method "$reflection_method" "$reflection_failure" "$reflection_collection" "$reflection_stage"
                    done
                done
            done
        done
    done
    for reflection_field in template data; do
        for scoped_field in template data; do
        for scoped_method in bind bindTo call; do
            for scoped_collection in --without-collector ''; do
                layout_proof scoped-closure "$scoped_field" "$scoped_method" "$scoped_collection"
            done
        done
    done
    for scoped_missing in bind bindTo call; do
        layout_proof scoped-closure template bind --missing-hook "$scoped_missing"
    done
    for reflection_stage in '' --during-generation; do
            for reflection_collection in --without-collector ''; do
                layout_proof reflection-write "$reflection_field" "$reflection_stage" "$reflection_collection" --unmapped
            done
        done
    done
    for reflection_field in template data; do
        for reflection_outcome in success failed; do
            reflection_options=()
            [[ "$reflection_outcome" != failed ]] || reflection_options+=(--failed)
            layout_proof reflection-write "$reflection_field" "${reflection_options[@]}" --during-generation --evidence-file /tmp/magelens-reflection-proof.json
            ./bin/application-compose exec -T phpfpm cat /tmp/magelens-reflection-proof.json > .runtime/layout-reflection-proof.json
            ./bin/runner node tests/layout-reflection-report-proof.cjs "$reflection_field" "$reflection_outcome" .runtime/layout-reflection-proof.json
        done
    done
    layout_cases opaque-action --without-collector ''
    for action_type_option in --without-collector ''; do
        layout_proof argument-fields --action-types "$action_type_option"
    done
    for action_type_missing in --missing-action-dispatch-pre --missing-action-dispatch-post --missing-action-dispatch-both; do
        layout_proof argument-fields --action-types "$action_type_missing"
    done
    for metadata_case in '' --programmatic; do
        for metadata_collection in --without-collector ''; do
            layout_proof head-metadata "$metadata_case" "$metadata_collection"
        done
    done
    layout_cases page-falsy --without-collector '' --missing-removal-pre --missing-removal-post --missing-removal-both
    layout_cases configured-url --without-collector ''
    for configured_case in '' --action --nested-failure; do
        for configured_collection in --without-collector ''; do
            layout_proof configured-fields "$configured_case" "$configured_collection"
        done
    done
    layout_proof configured-fields --missing-create
    for named_parameter_option in --without-collector '' --custom-parameter-string; do
        layout_proof nested-modifiers --parameters "$named_parameter_option"
    done
    for named_parameter_missing in --missing-parameter-pre --missing-parameter-post --missing-parameter-both --missing-parameter-string-pre --missing-parameter-string-post --missing-parameter-string-both --missing-parameter-map-pre --missing-parameter-map-post --missing-parameter-map-both; do
        layout_proof nested-modifiers --parameters "$named_parameter_missing"
    done
    layout_cases nested-modifiers --without-collector ''
    for direct_data_variant in '' --external-writer --untouched; do
        layout_proof direct-data --without-collector ${direct_data_variant:+"$direct_data_variant"}
        layout_proof direct-data ${direct_data_variant:+"$direct_data_variant"}
    done
    for data_reference_mode in return alias foreach; do
        for data_reference_collection in --without-collector ''; do
            layout_proof data-reference "$data_reference_mode" "$data_reference_collection"
        done
    done
    for implementation_field in '' --data; do
        for template_field in clean literal variable braced foreign public hook reflection opaque edit symlink missing class-limit file-limit access-limit record-limit; do
            xml_proof xml-layout-template-field-proof.php "$template_field" "$implementation_field"
        done
    done
    layout_cases template-value --missing-constructor-pre --missing-constructor-post --missing-getter --missing-setter --missing-query --method-limit --method-name-limit
    layout_proof failed-action --without-collector
    layout_proof failed-action
    layout_cases failed-action --missing-action-pre --missing-action-post --missing-evaluation-pre --missing-evaluation-post --action-depth
    layout_proof failed-action --partial-only
    for action_interpreter in --missing-interpreter-pre --missing-interpreter-post; do
        layout_proof failed-action "$action_interpreter" --partial-only
    done
    for shared_case in guarded unguarded distinct; do
        layout_proof shared-action "$shared_case" --without-collector
        layout_proof shared-action "$shared_case"
    done
    layout_cases shared-action --alias-limit --binding-limit
    for shared_missing in --missing-process --missing-snapshot; do
        layout_proof shared-action unguarded "$shared_missing"
    done
    for storage_case in array-access object-error; do
        layout_proof argument-storage "$storage_case" --without-collector
        layout_proof argument-storage "$storage_case"
    done
    for callback_case in healthy pre post; do
        callback_result=$(layout_proof callback-health "$callback_case" 2>&1)
        printf '%s\n' "$callback_result"
        if [[ "$callback_result" == *'OpenTelemetry:'* || "$callback_result" == *'private-callback-payload'* ]]; then
            fail 'Layout callback failure escaped into native output.'
        fi
    done
    for callback_case in healthy throw depth trace-limit location; do
        xml_proof xml-layout-runtime-hooks.test.php "$callback_case"
    done
    for names_case in blocks move containers; do
        for names_collection in --without-collector ''; do
            names_options=()
            if [[ -n "$names_collection" ]]; then names_options+=("$names_collection"); fi
            names_result=$(layout_proof names-hook "$names_case" "${names_options[@]}" 2>&1)
            printf '%s\n' "$names_result"
            if [[ "$names_result" == *'OpenTelemetry:'* ]]; then fail 'Numeric layout names caused an instrumentation warning.'; fi
        done
    done
    for guard_case in native guard-only zero-hit unvisited-scope unguarded dynamic equal-write custom-snapshot snapshot-limit delegated-flag delegated-scope failed-flag; do
        guard_native=$(layout_proof action-guard "$guard_case" --without-collector)
        printf '%s\n' "$guard_native"
        guard_options=()
        if [[ "$guard_case" == custom-snapshot ]]; then
            guard_reads=$(printf '%s\n' "$guard_native" | sed -n 's/^Native action schedule reads: //p')
            [[ -n "$guard_reads" ]] || fail 'Missing native action schedule getter baseline.'
            guard_options=(--expected-reads "$guard_reads")
        fi
        layout_proof action-guard "$guard_case" "${guard_options[@]}"
    done
    for guard_observation in process snapshot scope flag; do
        for guard_side in '' -pre -post; do
            layout_proof action-guard "missing-$guard_observation$guard_side"
        done
        layout_proof action-guard "$guard_observation-depth"
    done
    for descriptor_case in native redeclared accessor hook magic; do
        descriptor_native=$(layout_proof file-descriptor-hook "$descriptor_case" --without-collector)
        printf '%s\n' "$descriptor_native"
        descriptor_reads=$(printf '%s\n' "$descriptor_native" | sed -n 's/^Native file-descriptor reads: //p')
        [[ -n "$descriptor_reads" ]]
        layout_proof file-descriptor-hook "$descriptor_case" --expected-reads "$descriptor_reads"
    done
    for file_list_case in native hook magic; do
        file_list_baseline=$(layout_proof file-list-hook "$file_list_case" --without-collector)
        printf '%s\n' "$file_list_baseline"
        file_list_reads=$(printf '%s\n' "$file_list_baseline" | sed -n 's/^Native file-list reads: //p')
        [[ -n "$file_list_reads" ]] || fail 'Missing native file-list getter baseline.'
        layout_proof file-list-hook "$file_list_case" --expected-reads "$file_list_reads"
    done
    for validation_case in native missing unset-dependencies override parent-override; do
        layout_proof template-validation-hook "$validation_case" --without-collector
    done
    layout_cases template-validation-hook native missing unset-dependencies override parent-override missing-pre missing-post missing-both
    for layout_cache_case in cold package merge schedule stale-provider; do
        layout_proof merge-cache "$layout_cache_case" --without-collector
        layout_proof merge-cache "$layout_cache_case" --evidence-file /tmp/magelens-layout-cache-proof.json
        ./bin/application-compose exec -T phpfpm cat /tmp/magelens-layout-cache-proof.json > .runtime/layout-cache-proof.json
        ./bin/runner node tests/layout-merge-cache-report-proof.cjs "$layout_cache_case" .runtime/layout-cache-proof.json
    done
    layout_cases cache-hook native equal ui missing-read missing-loader missing-pre missing-post depth
    xml_proof xml-config-theme-proof.php
    layout_cases page-cache-hook native warm equal missing-pre missing-post depth
    (
        invalid_class=src/app/code/MageLens/Compatibility/view/frontend/layout/coverageprobe_classdefault_index.xml
        [[ ! -e "$invalid_class" ]] || fail 'Disposable invalid class fixture path already exists.'
        cleanup_invalid_class() {
            local result=$?
            trap - EXIT
            if [[ -e "$invalid_class" ]]; then rm -- "$invalid_class"; fi
            ./bin/runner node bin/prepare.cjs --runtime-only --theme-roots .runtime/active-themes.json || result=1
            exit "$result"
        }
        trap cleanup_invalid_class EXIT
        trap 'exit 130' INT
        trap 'exit 143' TERM
        cp tests/fixtures/compatibility/invalid-layout/class-empty.xml "$invalid_class"
        ./bin/runner node bin/prepare.cjs --runtime-only --theme-roots .runtime/active-themes.json
        layout_proof class-hook empty-class
    )
    layout_cases argument-hook native reader generator missing-interpreter missing-reader missing-generator missing-action batch-depth interpreter-depth action-depth argument-limit
    (
        provider_proof() {
            layout_proof disabled-module "$@"
        }
        cleanup_provider_mode() {
            local result=$?
            trap - EXIT
            provider_proof --clear-output-disabled || result=1
            ./bin/application-compose exec -T phpfpm php bin/magento cache:clean config layout || result=1
            exit "$result"
        }
        trap cleanup_provider_mode EXIT
        trap 'exit 130' INT
        trap 'exit 143' TERM
        provider_proof --without-collector --enabled
        provider_proof --enabled
        provider_proof --set-output-disabled
        ./bin/application-compose exec -T phpfpm php bin/magento cache:clean config layout
        provider_proof --without-collector --output-disabled
        provider_proof --output-disabled
        ./bin/application-compose exec -T phpfpm php bin/magento module:disable MageLens_LayoutDisabled
        provider_proof --clear-output-disabled
        ./bin/application-compose exec -T phpfpm php bin/magento cache:clean config layout
        provider_proof --without-collector
        provider_proof
        provider_proof --without-collector --unvisited
        provider_proof --unvisited
        for provider_missing in --missing-filter-pre --missing-filter-post --missing-filter-candidates; do
            provider_proof "$provider_missing"
        done
    )
    prove_xml_failure_keeps_php_coverage
    prove_added_store_is_unmeasured
    prove_changed_value_is_unmeasured
}

run_ui_component_proofs() (
    local proof=xml-ui-native-proof.php app=/var/www/html run baseline collected warmed cache_only
    local admin_design=src/app/design/adminhtml
    local composer_theme=src/vendor/magelens/ui-composer-proof
    if [[ -d .runtime/app/design/adminhtml ]]; then admin_design=.runtime/app/design/adminhtml; fi
    local local_theme="$admin_design/MageLens/ui-proof"
    run=$(./bin/application-compose exec -T phpfpm php -r 'echo bin2hex(random_bytes(16));')
    cleanup_ui_proof() {
        local result=$?
        trap - EXIT
        xml_proof "$proof" "$app" --clear-fixture-cache || result=1
        rm -rf -- "coverage/raw/xml-ui/$run" "$local_theme" "$composer_theme"
        exit "$result"
    }
    [[ ! -e "$local_theme" && ! -e "$composer_theme" ]] || fail 'Native UI theme fixture paths already exist.'
    trap cleanup_ui_proof EXIT
    trap 'exit 130' INT
    trap 'exit 143' TERM
    mkdir -p "$local_theme" "$composer_theme"
    cp -a tests/fixtures/ui-module/themes/local/. "$local_theme/"
    cp -a tests/fixtures/ui-module/themes/composer/. "$composer_theme/"
    xml_proof "$proof" "$app" --clear-fixture-cache
    baseline=$(xml_proof "$proof" "$app") || { printf "%s\n" "$baseline" >&2; return 1; }
    cache_only=$(xml_proof "$proof" "$app" --expect-cache-only "$run") || { printf "%s\n" "$cache_only" >&2; return 1; }
    xml_proof "$proof" "$app" --clear-fixture-cache
    collected=$(xml_proof "$proof" "$app" --collect "$run") || { printf "%s\n" "$collected" >&2; return 1; }
    warmed=$(xml_proof "$proof" "$app" --collect-warm "$run") || { printf "%s\n" "$warmed" >&2; return 1; }
    ./bin/runner node tests/verify-ui-native-report.cjs "coverage/raw/xml-ui/$run"
    [[ "$baseline" == "$cache_only" && "$baseline" == "$collected" && "$baseline" == "$warmed" ]] \
        || fail 'Collection changed native UI output or provider calls.'
    printf 'Verified native Admin UI output, provider calls, original lines and cache ownership.\n'
)
