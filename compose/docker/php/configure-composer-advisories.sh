#!/usr/bin/env bash
# Copyright (c)  MageLens
# SPDX-License-Identifier: Elastic-2.0
# License: see LICENSE in the repository root.

set -euo pipefail

# Only the downloaded project uses these resolution exceptions. Keep every
# finding visible in composer audit, including after the project is copied.
exceptions=$(php -r '
    $project = json_decode(file_get_contents("composer.json"), true, flags: JSON_THROW_ON_ERROR);
    // Replace the previous list even on retries of a partially staged download.
    $exceptions = [];
    if (($project["require"]["magento/product-community-edition"] ?? null) === "2.4.9") {
        $predis = [
            "on-audit" => false,
            "reason" => "Magento 2.4.9 requires predis/predis ^2.0. Allow only for local development until a compatible fix is available."
        ];
        $exceptions = [
            "PKSA-b567-hr8h-6y87" => $predis,
            "PKSA-hqv4-17sz-1xjt" => $predis,
            "PKSA-9dc3-9gw5-3ypy" => $predis,
            "PKSA-b9nx-czcm-7mvn" => $predis,
        ];
    }
    echo json_encode($exceptions, JSON_THROW_ON_ERROR);
')
exec "${1:-composer}" config policy.advisories.ignore-id --json "$exceptions"
