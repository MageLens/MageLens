// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const assert = require('node:assert/strict');
const {projectFile} = require('../project-path.cjs');
const pins = require(projectFile('docker/demo.lock.json'));

const controllerFiles = ['Post/View.php', 'Category/View.php']
    .map(file => 'app/code/MageOS/Blog/Controller/' + file);

function validateCoverage(coverage) {
    const {controllers, covered, total, percent} = coverage;
    assert.deepEqual(controllers.map(item => item.file), controllerFiles);
    for (const item of controllers) {
        assert.ok(Number.isSafeInteger(item.total) && item.total > 0,
            'Both targeted storefront controllers must have measurable executable lines');
        assert.ok(Number.isSafeInteger(item.covered) && item.covered >= 0 && item.covered <= item.total,
            'Invalid covered line count for ' + item.file);
    }
    assert.equal(covered, controllers.reduce((sum, item) => sum + item.covered, 0));
    assert.equal(total, controllers.reduce((sum, item) => sum + item.total, 0));
    assert.equal(percent, (100 * covered / total).toFixed(2));
}

function validateJourneys(tests, theme, allowFailures) {
    assert.ok(['luma', 'hyva'].includes(theme), 'Unknown demo theme');
    const expected = theme === 'luma' ? [...pins.journeys, ...pins.lumaJourneys].sort() : pins.journeys;
    assert.deepEqual(tests.map(test => test.title).sort(), expected);
    assert.ok(tests.every(test => ['passed', 'failed', 'skipped', 'pending'].includes(test.status)),
        'Demo journey results must have a recognized status');
    if (!allowFailures) assert.ok(tests.every(test => test.status === 'passed'), 'All demo journeys must pass');
}

function validateRevisions(revisions, commit) {
    assert.match(commit, /^[a-f0-9]{40}$/);
    assert.deepEqual(revisions, {magelens: {repository: 'MageLens/MageLens', commit}, pins});
}

module.exports = {controllerFiles, validateCoverage, validateJourneys, validateRevisions};
