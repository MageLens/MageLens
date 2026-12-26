#!/usr/bin/env bash
# Copyright (c)  MageLens
# SPDX-License-Identifier: Elastic-2.0
# License: see LICENSE in the repository root.

set -euo pipefail

# Only the downloaded project uses these resolution exceptions. Keep every
# finding visible in composer audit, including after the project is copied.
exceptions=$(php -r '
    $project = json_decode(file_get_contents("composer.json"), true, flags: JSON_THROW_ON_ERROR);
    $predis = ["on-audit" => false, "reason" => "Local development with platforms requiring predis/predis 2.x."];
    $exceptions = [
        "PKSA-b567-hr8h-6y87" => $predis,
        "PKSA-f9j7-4qg7-xnh7" => $predis,
        "PKSA-xn7j-m1zk-v6f1" => [
            "on-audit" => false,
            "reason" => "The pinned platforms require laminas/laminas-filter 2.x for local development."
        ],
    ];
    // Magento 2.4.9 requires ^2.0. Mage-OS 4.2.0 can use the fixes in 3.8.2.
    if (($project["require"]["magento/product-community-edition"] ?? null) === "2.4.9") {
        $exceptions["PKSA-hqv4-17sz-1xjt"] = $predis;
        $exceptions["PKSA-9dc3-9gw5-3ypy"] = $predis;
    }
    echo json_encode($exceptions, JSON_THROW_ON_ERROR);
')
exec "${1:-composer}" config policy.advisories.ignore-id --json "$exceptions"
