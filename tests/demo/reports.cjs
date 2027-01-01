// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {readJson} = require('@magelens/core/shared-coverage/v1/data');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {validateCoverage, validateJourneys, validateRevisions} = require('./coverage.cjs');
const {verifyTemplates} = require('./templates.cjs');

function readReports(directory, commit, attempt, matrixResult) {
    assert.match(commit, /^[a-f0-9]{40}$/);
    assert.match(attempt, /^[1-9][0-9]*$/);
    assert.ok(['success', 'failure'].includes(matrixResult), 'Expected the demo matrix result');

    const expected = ['luma-cypress', 'luma-playwright', 'hyva-cypress', 'hyva-playwright'];
    const reports = new Map();
    for (const name of expected) {
        const source = path.join(directory, `demo-report-${name}-attempt-${attempt}`);
        if (!fs.existsSync(path.join(source, 'index.html'))) continue;
        const result = readJson(path.join(source, 'demo-result.json'));
        const summary = readJson(path.join(source, 'summary.json'));
        assert.equal(result.commit, commit);
        validateRevisions(result.revisions, commit);
        assert.equal(`${result.theme}-${result.runner}`, name);
        assert.equal(result.run, summary.run);
        validateJourneys(result.tests, matrixResult === 'failure');
        validateCoverage(result.coverage);
        reports.set(name, {source, result});
    }
    if (matrixResult === 'success') {
        const missing = expected.filter(name => !reports.has(name));
        assert.equal(missing.length, 0,
            'Successful demo matrix is missing reports from attempt ' + attempt + ': ' + missing.join(', ') + '. Re-run all jobs.');
        for (const [theme, label] of [['hyva', 'Hyvä'], ['luma', 'Luma']]) {
            const cypress = verifyTemplates(reports.get(theme + '-cypress').source, theme);
            const playwright = verifyTemplates(reports.get(theme + '-playwright').source, theme);
            assert.deepEqual(cypress, playwright, label + ' template coverage differs between Cypress and Playwright');
        }
    }
    assert.ok(reports.size, 'No validated demo reports are available for this commit and attempt');
    return reports;
}

module.exports = {readReports};
