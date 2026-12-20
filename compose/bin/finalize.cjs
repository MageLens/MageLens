// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {readXmlJson} = require('./xml-report/json.cjs');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const {versionReportData} = require('@magelens/core/shared-coverage/v1');
const {sourceHashes} = require('./prepare.cjs');
const {badge, cypressBadge, testOutcome, setBadgeSection, formatPercent} = require('./badges.cjs');
const {writeIndex, templateLimitations} = require('./report-index.cjs');
const {writeReport: writeHtmlValidationReport} = require('./html-validation.cjs');
const {buildCoverage} = require('./combined-report/data.cjs');
const {writeCombinedReport} = require('./combined-report/index.cjs');
const {templateReport} = require('./template-report.cjs');
const {writeDatabase} = require('./report-database.cjs');
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const run = read('coverage/run.json');
const php = read('coverage/php/coverage-summary.json');
const js = read('coverage/js/coverage-summary.json');
const templates = templateReport(read('coverage/templates/coverage-summary.json'));
const includeMachineReport = process.argv.includes('--include-machine-report');
const mapRecords = includeMachineReport ? {} : {files: ({path, reason, lines, declarations}) => ({path, reason, lines,
    declarations: declarations.map(({id, state, startLine, endLine, highlightEndLine}) => ({id, state, startLine, endLine, highlightEndLine}))})};
const xml = readXmlJson('coverage/xml/coverage.json', {omit: ['requests'], mapRecords});
assert.equal(xml.run, run.id);
assert.equal(xml.complete, true);
assert.equal(xml.percent, xml.total ? xml.covered / xml.total * 100 : null, 'Invalid XML coverage percentage');
assert.equal(xml.sourcesUnchanged, true);
assert.deepEqual(xml.collectorErrors, []);
const runner = run.runner || 'cypress';
assert.ok(['cypress', 'playwright'].includes(runner));
const label = runner === 'playwright' ? 'Playwright' : 'Cypress';
const tests = read(`coverage/${runner}-results.json`);
const cli = read('coverage/cli-results.json');
for (const results of [tests, cli]) assert.equal(results.run, run.id);
// Test outcomes are reported separately from coverage; failed tests do not block publication.
const outcomes = {[runner]: testOutcome(tests), cli: testOutcome(cli)};
const exits = read('coverage/suite-status.json');
assert.equal(exits.run, run.id);
for (const [suite, results] of [[runner, tests], ['cli', cli]]) {
    const name = suite === 'cli' ? 'CLI' : label;
    // Without a failed test, a failed suite status means a runner error, which publishes nothing.
    assert.ok((exits[suite] !== 0) === (results.totalFailed > 0) && (outcomes[suite].status === 'failed') === (results.totalFailed > 0),
        `The ${name} suite ended with exit status ${exits[suite]} and run status ${results.status ?? 'none'} but reported ${results.totalFailed} failed tests`);
}
assert.ok(outcomes[runner].passed + outcomes[runner].failed > 0, `No ${label} test was executed`);
assert.equal(php.run, run.id);
assert.ok(php.requests.length > 0, 'No current-run PHP requests were collected');
assert.equal(php.commands.length, cli.commands, 'Missing or extra current-run CLI PHP coverage');
if (php.collection === 'manifest') {
    assert.ok([...php.requests, ...php.commands].every(record => record.mode === 'hit-only'), 'Expected validated native hit-only exports');
}
assert.equal(templates.schemaVersion, 2);
assert.ok(templates.templates.every(template => template.path.endsWith('.html') || template.path.endsWith('.phtml') && template.kind === 'browser-phtml'), 'Only HTML and browser PHTML belong in template coverage');
for (const [covered, total] of [[php.covered, php.total], [js.total.statements.covered, js.total.statements.total], [templates.lines.covered, templates.lines.total], [xml.covered, xml.total]]) {
    assert.ok(Number.isFinite(covered) && Number.isFinite(total) && covered >= 0 && covered <= total, 'Invalid coverage totals');
}
assert.deepEqual(sourceHashes(run.roots), run.sources, 'Original sources changed during instrumentation');
for (const type of ['php', 'js', 'templates', 'xml']) {
    const html = fs.readFileSync(`coverage/${type}/index.html`, 'utf8');
    assert.ok(/<html/i.test(html), `Missing HTML entry point: ${type}`);
}
const scope = read('coverage/javascript-scope.json');
assert.equal(scope.run, run.id);
const combined = buildCoverage({run, templates, scope, php: read('coverage/php/line-coverage.json'),
    javascript: read('coverage/js/coverage-final.json'), xml: xml.files, xmlWarnings: xml.warnings});
const files = writeCombinedReport(combined);
const metrics = {
    xml: {label: 'XML configuration lines', percent: xml.percent},
    php: {label: 'PHP lines', percent: php.percent},
    js: {label: 'JavaScript statements', percent: js.total.statements.total ? js.total.statements.pct : 0},
    templates: {label: 'Template executable lines', status: templates.status, percent: templates.lines.percent}
};
const generatedAt = new Date().toISOString();
const htmlValidation = writeHtmlValidationReport(run);
const limitations = templateLimitations(templates);
// The coverage database is opt-in: it costs generation time and disk space on every run.
if (includeMachineReport) writeDatabase({run, generatedAt, php, js, templates, templateLimitations: limitations, xml, measured: process.argv.includes('--measure')});
writeIndex({run, generatedAt, templates, outcomes, htmlValidation, combined, files});
fs.writeFileSync('coverage/summary.json', JSON.stringify(versionReportData({run: run.id, generatedAt, tests: outcomes, metrics, htmlValidation,
    templateLimitations: limitations}), null, 2));
fs.mkdirSync('coverage/badges', {recursive: true});
fs.writeFileSync(`coverage/badges/${runner}.svg`, cypressBadge(tests, runner));
for (const [type, metric] of Object.entries(metrics)) {
    fs.writeFileSync(`coverage/badges/${type}.svg`, badge(type, metric.percent, metric.status));
}
const executed = outcomes[runner].passed + outcomes[runner].failed;
if (process.argv.includes('--update-readme')) setBadgeSection(`[![${label}: ${outcomes[runner].passed}/${executed} passed](coverage/badges/${runner}.svg)](coverage/index.html)\n` + Object.entries(metrics).map(([type, metric]) =>
    `[![${metric.label}: ${formatPercent(metric.percent, metric.status)}](coverage/badges/${type}.svg)](coverage/${type}/index.html)`
).join('\n') + `\n\nFull ${label} run: \`${run.id}\` · ${generatedAt}`);
fs.rmSync('coverage/.active-run', {force: true});
console.log('Verified all reports, current PHP collection and unchanged original sources.');
console.log(JSON.stringify(metrics, null, 2));
for (const [suite, outcome] of Object.entries(outcomes).filter(([, outcome]) => outcome.status === 'failed')) {
    console.error(`Failed ${suite === 'cli' ? 'CLI' : label} tests (${outcome.failed} of ${outcome.passed + outcome.failed}):\n` +
        outcome.failedTests.map(title => `  - ${title}`).join('\n'));
}
