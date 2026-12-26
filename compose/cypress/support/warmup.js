// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

// Keep instrumented templates functional without recording coverage or a PHP token.
const {observeExecution} = require('@magelens/magento-template-coverage/browser');
const {installCypressWarmup, pendingModules} = require('@magelens/core/browser-suite/v1/browser');
const {installCypressAdminDependencies} = require('../../bin/browser-navigation.cjs');

beforeEach(() => installCypressAdminDependencies());

installCypressWarmup({
    initialize(win) { observeExecution(win, () => {}); },
    inspect(win) {
        return {
            pendingModules: pendingModules(win),
            initializerMarkers: win?.document.querySelectorAll('[data-mage-init], script[type="text/x-magento-init"]').length
        };
    },
    checkReady(state) {
        expect(state.pendingModules, 'RequireJS components and templates resolved').to.deep.equal([]);
    }
});
