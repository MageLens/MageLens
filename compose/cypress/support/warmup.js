// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

// Keep instrumented templates functional without recording coverage or a PHP token.
const {observeExecution} = require('@magelens/magento-template-coverage/browser');
const {installCypressWarmup} = require('@magelens/core/browser-suite/v1/browser');
const {installCypressAdminDependencies} = require('../../bin/browser-navigation.cjs');

beforeEach(() => installCypressAdminDependencies());

installCypressWarmup({
    requireModules: true,
    initialize(win) { observeExecution(win, () => {}); },
    inspect(win) {
        return {
            initializerMarkers: win?.document.querySelectorAll('[data-mage-init], script[type="text/x-magento-init"]').length
        };
    }
});
