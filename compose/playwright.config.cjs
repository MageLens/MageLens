// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {defineConfig} = require('@playwright/test');
const {playwrightSpecMatch} = require('./bin/project.cjs');
const {playwrightConfig} = require('@magelens/core/coverage-command/v1');

module.exports = defineConfig(playwrightConfig({
    origin: 'https://magelens.test',
    testMatch: playwrightSpecMatch()
}));
