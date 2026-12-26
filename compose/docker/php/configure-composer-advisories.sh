#!/usr/bin/env bash
# Copyright (c)  MageLens
# SPDX-License-Identifier: Elastic-2.0
# License: see LICENSE in the repository root.

# The pinned platforms require predis/predis ^2.0 and laminas/laminas-filter ^2.33.
# Remove each exception when both platform pins accept a patched version.
# Entries with on-audit set to false allow resolution and preserve audit findings.
exec "${1:-composer}" config policy.advisories.ignore-id --json '{
    "PKSA-b567-hr8h-6y87": "The pinned platforms require predis/predis 2.x.",
    "PKSA-f9j7-4qg7-xnh7": "The pinned platforms require predis/predis 2.x.",
    "PKSA-hqv4-17sz-1xjt": {
        "on-audit": false,
        "reason": "Magento 2.4.9 requires predis/predis 2.x for local development."
    },
    "PKSA-9dc3-9gw5-3ypy": {
        "on-audit": false,
        "reason": "Magento 2.4.9 requires predis/predis 2.x for local development."
    },
    "PKSA-xn7j-m1zk-v6f1": {
        "on-audit": false,
        "reason": "The pinned platforms require laminas/laminas-filter 2.x for local development."
    }
}'
