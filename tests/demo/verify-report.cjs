// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {controllerFiles, validateCoverage} = require('./coverage.cjs');

const [coverage, output, runner, theme, commit] = process.argv.slice(2);
const resultFile = path.join(output, 'demo-result.json');
fs.rmSync(resultFile, {force: true});
const read = file => JSON.parse(fs.readFileSync(path.join(coverage, file), 'utf8'));
const run = read('run.json');
const report = read('.site/summary.json');
const results = read(`${runner}-results.json`);
assert.equal(run.runner, runner);
assert.equal(report.run, run.id, 'The published report must belong to this run');
assert.equal(results.run, run.id, 'The browser results must belong to this run');

const lines = read('php/line-coverage.json');
const controllers = controllerFiles.map(file => {
    const counters = Object.values(lines[file] ?? {});
    assert.ok(counters.every(count => count === 0 || count === 1), 'Invalid PHP line coverage for ' + file);
    return {file, covered: counters.filter(count => count === 1).length, total: counters.length};
});
const covered = controllers.reduce((sum, item) => sum + item.covered, 0);
const total = controllers.reduce((sum, item) => sum + item.total, 0);
const percent = total ? (100 * covered / total).toFixed(2) : null;

const coverageResult = {covered, total, percent, controllers};

console.log(`${theme}/${runner}: ${results.totalPassed}/2 tests passed, ${covered}/${total} targeted PHP lines (${percent ?? 'unmeasured'}%).`);
assert.deepEqual(results.tests.map(test => test.title).sort(), [
    'filters category articles and keeps unpublished content private',
    'lets a reader open a published article from the blog'
]);
assert.equal(results.totalTests, 2);
validateCoverage(coverageResult);
// The staging step can publish diagnostics for a failed journey after coverage passes.
fs.writeFileSync(resultFile, JSON.stringify({
    commit, theme, runner, run: run.id, browser: results.browser,
    tests: results.tests, coverage: coverageResult
}, null, 2) + '\n');
assert.ok(results.tests.every(test => test.status === 'passed'), 'Both demo journeys must pass');
