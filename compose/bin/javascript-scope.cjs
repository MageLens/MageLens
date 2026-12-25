// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const path = require('node:path');
const {createScope} = require('@magelens/core/istanbul-coverage/v1');
const {isCoverageExcluded, readCoverageConfig} = require('./project.cjs');

function createJavascriptScope(sourceFiles, config = readCoverageConfig().javascript || {}) {
    const files = sourceFiles.filter(file => file.endsWith('.js')).map(file =>
        path.relative(path.resolve('src'), path.resolve(file)).replaceAll('\\', '/'));
    return createScope(files, config, {
        sourceRoot: 'src',
        exclusion: (file, configured) => isCoverageExcluded(file)
            ? {path: file, reason: 'Test, setup, or build tooling; not browser runtime code.'} : configured
    });
}

module.exports = {createJavascriptScope};
