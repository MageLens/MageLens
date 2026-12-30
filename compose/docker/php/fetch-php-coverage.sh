#!/bin/sh
# Copyright (c)  MageLens
# SPDX-License-Identifier: Elastic-2.0
# License: see LICENSE in the repository root.
set -eu

# Standalone PHP builds and store adapters have no runner node_modules.
archive=$(mktemp)
trap 'rm "$archive"' EXIT
curl -fsSL --retry 4 --retry-max-time 120 --connect-timeout 20 --max-time 60 "https://codeload.github.com/MageLens/Core/tar.gz/refs/tags/v${CORE_VERSION}" -o "$archive"
echo "$CORE_SHA512  $archive" | sha512sum -c -
mkdir -p /opt/php-coverage
tar xzf "$archive" --strip-components=3 -C /opt/php-coverage --wildcards '*/php-coverage/v1/*'
chmod 0755 /opt/php-coverage
chmod 0644 /opt/php-coverage/*
