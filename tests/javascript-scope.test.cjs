// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {projectFile} = require('./project-path.cjs');
const {scopeContract} = require('@magelens/core/istanbul-coverage/v1/contract');
const {createJavascriptScope} = require(projectFile('bin/javascript-scope.cjs'));

scopeContract(createJavascriptScope, {
    unvisited: 'app/code/A/unvisited.js',
    original: 'vendor/a/b/library.js',
    minified: 'vendor/a/b/library.min.js',
    excluded: 'vendor/a/b/view/frontend/tailwind/config.js',
    example: 'app/code/A/example.js'
});
