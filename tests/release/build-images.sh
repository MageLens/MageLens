#!/usr/bin/env bash
# Copyright (c)  MageLens
# SPDX-License-Identifier: Elastic-2.0
# License: see LICENSE in the repository root.

# Shared native image build and regression checks for PR CI and the qualified publisher.
source "$(dirname "$0")/../common.sh"
mode=${1:-publish}
release_repository=$(node -p 'require("./bin/image-inputs.cjs").repository')
release_source=$(node -p 'require("./bin/image-inputs.cjs").repositoryUrl')
release_registry=$(node -p 'require("./bin/image-inputs.cjs").imageRegistry')
[[ "$mode" == test || "$mode" == publish ]] || fail 'Unknown image build mode.'
[[ "$mode" == test ]] || [[ "${GITHUB_REPOSITORY:-}" == "$release_repository" && "${GITHUB_EVENT_NAME:-}" == workflow_dispatch ]] || fail 'Images are published only by the MageLens release workflow.'
architecture=$(docker info --format '{{.Architecture}}')
case "$architecture" in
    x86_64|amd64) architecture=amd64 ;;
    aarch64|arm64) architecture=arm64 ;;
    *) fail "Unsupported image architecture: $architecture" ;;
esac
export MAGELENS_IMAGE_PLATFORM="linux/$architecture"
output="$ROOT/.runtime/release-images/$architecture"
mkdir -p "$output" coverage
version=$(node -p 'require("./package.json").version')
image_kinds=$(node -p 'require("./bin/image-inputs.cjs").kinds.join(" ")')
[[ $# -lt 2 ]] || { [[ "$mode" == test && " $image_kinds " == *" $2 "* ]] || fail 'Choose a known image kind in test mode.'; image_kinds=$2; }
if [[ " $image_kinds " == *' php '* || " $image_kinds " == *' php-8.5 '* ]]; then
    [[ -d .runtime/docker-magento/.git ]] || git clone --depth 1 --branch "$MARKSHUST_DOCKER_MAGENTO_VERSION" https://github.com/markshust/docker-magento.git .runtime/docker-magento
    [[ "$(git -C .runtime/docker-magento describe --tags --exact-match HEAD)" == "$MARKSHUST_DOCKER_MAGENTO_VERSION" ]] || fail 'Use the pinned Mark Shust checkout.'
fi
for kind in $image_kinds; do
    image="magelens-release-$kind:build"
    fingerprint=$(node bin/image-inputs.cjs inputs "$kind")
    if [[ "$kind" == php || "$kind" == php-8.5 ]]; then
        series=8.4
        [[ "$kind" != php-8.5 ]] || series=8.5
        select_php "$series"
        "$ROOT/bin/build-php-image" "$series"
        docker build --target portable --file docker/php/Dockerfile --tag "$image" \
            --label "org.magelens.inputs=$fingerprint" --label "org.opencontainers.image.source=$release_source" \
            --build-arg "PHP_IMAGE=$APPLICATION_PHP_IMAGE" --build-arg "EXPECTED_PHP_VERSION=$PHP_VERSION" \
            --build-arg "OPENTELEMETRY_VERSION=$OPENTELEMETRY_VERSION" --build-arg "OPENTELEMETRY_SHA256=$OPENTELEMETRY_SHA256" \
            --build-arg "PIE_VERSION=$PIE_VERSION" --build-arg "PCOV_VERSION=$PCOV_VERSION" .
        docker run --rm --entrypoint php \
            --mount "type=bind,source=$TESTS_ROOT,target=/tests,readonly" \
            --mount "type=bind,source=$ROOT/docker/php,target=/application/docker/php,readonly" \
            --env MAGELENS_REPORT_DATA=/application/docker/php/report-data.php \
            "$image" -d pcov.directory=/tmp -d pcov.exclude= /tests/php-report.test.php
        docker run --rm --network none --memory 256m --cpus 1 --user root --entrypoint sh \
            --mount "type=bind,source=$TESTS_ROOT,target=/workspace/tests,readonly" \
            --mount "type=bind,source=$ROOT/docker/php,target=/workspace/docker/php,readonly" \
            "$image" -c 'php /workspace/tests/xml.test.php && php /workspace/tests/xml-hooks.test.php'
    else
        runner=${kind#runner-}
        bash "$TESTS_ROOT/release/build-runner-image.sh" "$runner" "$image"
        checks=()
        [[ "$runner" != cypress ]] || checks=(--cypress-regressions)
        bash "$TESTS_ROOT/runner-container.sh" "$image" ${checks[@]+"${checks[@]}"}
        if [[ "$runner" == cypress ]]; then
            node -e 'const a=require("node:assert/strict");const r=require("./coverage/cypress-runner-results.json");a.equal(r.browserVersion,process.env.CHROME_VERSION);a.equal(r.browserName,"chrome-for-testing");'
        fi
    fi
    [[ "$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$image")" == "$MAGELENS_IMAGE_PLATFORM" ]] || fail 'Image architecture does not match the builder.'
    image_inputs=$(docker image inspect --format '{{index .Config.Labels "org.magelens.inputs"}}' "$image")
    [[ "$image_inputs" == "$fingerprint" ]] || fail "$kind ($MAGELENS_IMAGE_PLATFORM) has input fingerprint $image_inputs, expected $fingerprint."
    [[ "$mode" == publish ]] || continue
    # Push directly: Docker/OCI archives never enter Actions artifact storage.
    # A retry must not move the tag off the currently published digest. GHCR
    # requires a tagged version to remain when deleting a failed candidate.
    package=$(node -p 'require("./bin/image-inputs.cjs").packageFor(process.argv[1])' "$kind")
    tag="$version-linux-$architecture-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT"
    [[ "$kind" == "$package" ]] || tag="$tag-$kind"
    reference="$release_registry/$package:$tag"
    # Docker v2 schema 2 keeps HEALTHCHECK; the OCI image config has no field for it.
    skopeo copy --format v2s2 --digestfile "$output/$kind.digest" "docker-daemon:$image" "docker://$reference"
    digest=$(cat "$output/$kind.digest")
    if [[ "$kind" == runner-* ]]; then
        # Check the image users pull, not only the local build: readiness depends on its health check.
        published="magelens-release-$kind:published"
        skopeo copy "docker://$release_registry/$kind@$digest" "docker-daemon:$published"
        bash "$TESTS_ROOT/runner-container.sh" "$published" ${checks[@]+"${checks[@]}"}
        docker image rm "$published" >/dev/null
    fi
    node "$TESTS_ROOT/release/images.cjs" record "$kind" "$fingerprint" "$digest" "$output/$kind.json"
done
[[ "$mode" == publish ]] || exit 0
for kind in $image_kinds; do
    package=$(node -p 'require("./bin/image-inputs.cjs").packageFor(process.argv[1])' "$kind")
    digest=$(cat "$output/$kind.digest")
    skopeo inspect --no-creds "docker://$release_registry/$package@$digest" >/dev/null || \
        fail 'Anonymous image pull failed. For the first image release, set all three MageLens GHCR packages to Public in package settings, then rerun the publisher.'
done
