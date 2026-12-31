// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {createCliSuite} = require('@magelens/core/coverage-command/v1/cli');
const suite = createCliSuite({usage: 'Run CLI specs with ./bin/run-coverage'});

module.exports = {...suite, magento: suite.command('magento'), magerun: suite.command('magerun')};
