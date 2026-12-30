// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {checkValidation, checkSources, suiteOutcome} = require('./check-coverage-inputs.cjs');
const {readXmlJson} = require('./xml-report/json.cjs');
const fs = require('node:fs');
const {executedTests} = require('@magelens/core/browser-suite/v1');
const assert = require('node:assert/strict');
const {versionReportData, publishSummary} = require('@magelens/core/shared-coverage/v1');
const {metrics: badgeMetrics, prepare, setBadgeSection, formatPercent} = require('./badges.cjs');
const {writeIndex, templateLimitations} = require('./report-index.cjs');
const {writeReport: writeHtmlValidationReport} = require('./html-validation.cjs');
const {buildCoverage} = require('./combined-report/data.cjs');
const {writeCombinedReport} = require('./combined-report/index.cjs');
const {templateReport} = require('./template-report.cjs');
const {writeDatabase} = require('./report-database.cjs');
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const run = read('coverage/run.json');
checkValidation(run);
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
const command = require('@magelens/core/coverage-command/v1');
const {runner, tests} = command.browserReport(run);
const label = runner === 'playwright' ? 'Playwright' : 'Cypress';
const cli = read('coverage/cli-results.json');
const exits = read('coverage/suite-status.json');
const outcomes = {[runner]: suiteOutcome(run, runner, tests, exits), cli: suiteOutcome(run, 'cli', cli, exits)};
command.checkCollection(run, php, js, {cli: 'required', cliResults: cli, commandTools: ['magento', 'magerun'], totals: [templates.lines, xml]});
assert.equal(templates.schemaVersion, 2);
assert.ok(templates.templates.every(template => template.path.endsWith('.html') || template.path.endsWith('.phtml') && template.kind === 'browser-phtml'), 'Only HTML and browser PHTML belong in template coverage');
checkSources(run);
command.checkReportPages(['php', 'js', 'templates', 'xml'].map(type => type + '/index.html'));
const scope = read('coverage/javascript-scope.json');
assert.equal(scope.run, run.id);
const combined = buildCoverage({run, templates, scope, php: read('coverage/php/line-coverage.json'),
    javascript: read('coverage/js/coverage-final.json'), xml: xml.files, xmlWarnings: xml.warnings});
const metrics = badgeMetrics({xml, php, js, templates: {status: templates.status, percent: templates.lines.percent}});
const saveBadges = prepare({runner, tests, metrics});
const files = writeCombinedReport(combined);
const generatedAt = new Date().toISOString();
const htmlValidation = writeHtmlValidationReport(run);
const limitations = templateLimitations(templates);
// The coverage database is opt-in: it costs generation time and disk space on every run.
if (includeMachineReport) writeDatabase({run, generatedAt, php, js, templates, templateLimitations: limitations, xml, measured: process.argv.includes('--measure')});
writeIndex({run, generatedAt, templates, outcomes, htmlValidation, combined, files});
const summary = versionReportData({run: run.id, generatedAt, tests: outcomes, metrics, htmlValidation,
    templateLimitations: limitations});
const executed = executedTests(outcomes[runner]);
const updateReadme = () => setBadgeSection(`[![${label}: ${outcomes[runner].passed}/${executed} passed](coverage/badges/${runner}.svg)](coverage/index.html)\n` + Object.entries(metrics).map(([type, metric]) =>
    `[![${metric.label}: ${formatPercent(metric.percent, metric.status)}](coverage/badges/${type}.svg)](coverage/${type}/index.html)`
).join('\n') + `\n\nFull ${label} run: \`${run.id}\` · ${generatedAt}`);
publishSummary({summary, saveBadges, order: 'summary-first',
    after: process.argv.includes('--update-readme') ? updateReadme : undefined,
    message: 'Verified all reports, current PHP collection and unchanged original sources.'});
for (const [suite, outcome] of Object.entries(outcomes).filter(([, outcome]) => outcome.status === 'failed')) {
    console.error(`Failed ${suite === 'cli' ? 'CLI' : label} tests (${outcome.failed} of ${executedTests(outcome)}):\n` +
        outcome.failedTests.map(title => `  - ${title}`).join('\n'));
}
