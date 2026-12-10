#!/usr/bin/env bash
# Copyright (c)  MageLens
# SPDX-License-Identifier: Elastic-2.0
# License: see LICENSE in the repository root.

# Mage-OS 4.0.0 and Magento 2.4.9 require predis/predis ^2.0, and these two advisories cover
# every 2.x release, so Composer would refuse to install it. Any other advisory still blocks.
# TODO: remove once Mage-OS and Magento accept predis 3.7.1 or later.
exec "${1:-composer}" config policy.advisories.ignore-id --json '["PKSA-b567-hr8h-6y87","PKSA-f9j7-4qg7-xnh7"]'
