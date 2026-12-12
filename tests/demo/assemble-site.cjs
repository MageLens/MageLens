// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {validateCoverage, validateJourneys, validateRevisions} = require('./coverage.cjs');

const [directory, output, commit, attempt, matrixResult] = process.argv.slice(2);
assert.match(commit, /^[a-f0-9]{40}$/);
assert.match(attempt, /^[1-9][0-9]*$/);
assert.ok(['success', 'failure'].includes(matrixResult), 'Expected the demo matrix result');

const expected = ['luma-cypress', 'luma-playwright', 'hyva-cypress', 'hyva-playwright'];
const reports = new Map();
for (const name of expected) {
    const source = path.join(directory, `demo-report-${name}-attempt-${attempt}`);
    if (!fs.existsSync(path.join(source, 'index.html'))) continue;
    const result = JSON.parse(fs.readFileSync(path.join(source, 'demo-result.json'), 'utf8'));
    const summary = JSON.parse(fs.readFileSync(path.join(source, 'summary.json'), 'utf8'));
    assert.equal(result.commit, commit);
    validateRevisions(result.revisions, commit);
    assert.equal(`${result.theme}-${result.runner}`, name);
    assert.equal(result.run, summary.run);
    validateJourneys(result.tests, matrixResult === 'failure');
    validateCoverage(result.coverage);
    reports.set(name, source);
}
if (matrixResult === 'success') {
    const missing = expected.filter(name => !reports.has(name));
    assert.equal(missing.length, 0,
        'Successful demo matrix is missing reports from attempt ' + attempt + ': ' + missing.join(', ') + '. Re-run all jobs.');
}
assert.ok(reports.size, 'No validated demo reports are available for this commit and attempt');

for (const [name, source] of reports) {
    fs.cpSync(source, path.join(output, name), {recursive: true, errorOnExist: true, force: false});
}
const cases = [...reports.keys()];
fs.writeFileSync(path.join(output, 'publication.json'), JSON.stringify({commit, cases, matrixResult}, null, 2) + '\n');
const links = cases.map(name => `<li><a href="${name}/index.html">${name} coverage report</a> · <a href="${name}/demo-result.json">test result</a></li>`);
fs.writeFileSync(path.join(output, 'index.html'), `<!doctype html>
<html lang="en"><meta charset="utf-8"><title>MageLens demo reports</title>
<h1>MageLens demo reports</h1>
<p>Commit <code>${commit}</code></p>
${matrixResult === 'failure' ? '<p>One or more demo jobs failed. Reports shown passed coverage validation.</p>\n' : ''}<ul>${links.join('\n')}</ul>
</html>\n`);
