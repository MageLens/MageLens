// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {controllerFiles, validateCoverage, validateJourneys, validateRevisions} = require('./coverage.cjs');
const {verifyTemplates} = require('./templates.cjs');

const [coverage, output, runner, theme, commit, coverageOutcome, receipt] = process.argv.slice(2);
assert.ok(['success', 'failure'].includes(coverageOutcome), 'Expected the coverage step outcome');
const resultFile = path.join(output, 'demo-result.json');
fs.rmSync(resultFile, {force: true});
const read = file => JSON.parse(fs.readFileSync(path.join(coverage, file), 'utf8'));
const revisions = JSON.parse(fs.readFileSync(receipt, 'utf8'));
validateRevisions(revisions, commit);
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

console.log(`${theme}/${runner}: ${results.totalPassed}/${results.totalTests} tests passed, ${covered}/${total} targeted PHP lines (${percent ?? 'unmeasured'}%).`);
assert.equal(results.totalTests, results.tests.length);
assert.equal(results.totalPassed, results.tests.filter(test => test.status === 'passed').length);
validateJourneys(results.tests, coverageOutcome === 'failure');
validateCoverage(coverageResult);
if (coverageOutcome === 'success') {
    if (theme === 'hyva') {
        assert.ok(run.sources, 'Missing original demo sources');
        verifyTemplates(path.join(coverage, '.site'), run.sources);
    }
    const validation = read('html-validation/results.json');
    assert.equal(validation.run, run.id, 'The HTML audit must belong to this run');
    assert.ok(validation.audits.some(audit => !audit.notValidated && audit.test.includes('duplicate HTML attribute') &&
        audit.messages.some(message => message.rule === 'no-dup-attr')), 'Missing the demo duplicate attribute finding');
}
fs.writeFileSync(resultFile, JSON.stringify({
    commit, theme, runner, run: run.id, browser: results.browser, revisions,
    tests: results.tests, coverage: coverageResult
}, null, 2) + '\n');
