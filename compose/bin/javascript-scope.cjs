// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {createSourceScope} = require('@magelens/core/istanbul-coverage/v1');
const {isCoverageExcluded, readCoverageConfig} = require('./project.cjs');

function createJavascriptScope(sourceFiles, config = readCoverageConfig().javascript || {}) {
    return createSourceScope(sourceFiles, config, {
        accept: file => file.endsWith('.js'),
        exclude: isCoverageExcluded,
        reason: 'Test, setup, or build tooling; not browser runtime code.'
    });
}

module.exports = {createJavascriptScope};
