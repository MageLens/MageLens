// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {installPlaywrightAdminDependencies} = require('./browser-navigation.cjs');

require('@magelens/core/coverage-command/v1').runBrowser('playwright', {
    load: require,
    policy: {allowSkipped: true},
    env: {SAMPLE_PLAYWRIGHT_ADAPTER: require('node:path').resolve('playwright/support.cjs')},
    warmup: {
        async initialize(context) {
            const check = await installPlaywrightAdminDependencies(context);
            await require('@magelens/magento-template-coverage/playwright').installTemplateRuntime(context);
            return check;
        }
    }
});
