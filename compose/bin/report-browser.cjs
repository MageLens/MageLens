// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const fs = require('node:fs');
const path = require('node:path');
const {inventoryNote} = require('./template-report.cjs');
const {merge, readRecords} = require('@magelens/magento-template-coverage');
const {writeJavascript, writeTemplates} = require('./report-views/collectors.cjs');
const {createSourceReader} = require('./share-report-source.cjs');
const {createCoverageMap} = require('istanbul-lib-coverage');
const {createContext} = require('istanbul-lib-report');
const reports = require('istanbul-reports');
const {isCoverageExcluded} = require('./project.cjs');
const {checkSources, suiteOutcome, recordBrowserValidation} = require('./check-coverage-inputs.cjs');
const {browserEvidence} = require('./test-attempts.cjs');
const {checkBrowserRuntime, preparedJson, javascriptBaseline} = require('./prepare.cjs');
const read = file => JSON.parse(fs.readFileSync('coverage/' + file));
const run = read('run.json');
const machine = process.argv.includes('--include-machine-report');
const workflow = machine || Boolean(run.incomplete) || fs.existsSync('coverage/suite-status.json');
const runner = run.runner || 'cypress';

function reportJavascript(evidence) {
    // Standalone instrumentation probes can render raw maps without running a suite.
    // Workflow reports and private database imports require current execution.
    if (workflow) {
        if (!['cypress', 'playwright'].includes(runner)) throw new Error('Unknown browser runner');
        suiteOutcome(run, runner, read(`${runner}-results.json`), read('suite-status.json'), evidence);
    }
    // out.json is the Cypress input, but a generated aggregate for Playwright.
    // Never merge that aggregate back into the per-test snapshots on a re-report.
    const raw = runner !== 'playwright' && fs.existsSync('.nyc_output/out.json') ? JSON.parse(fs.readFileSync('.nyc_output/out.json')) : {};
    const actual = createCoverageMap(raw);
    if (runner === 'playwright' && fs.existsSync('.nyc_output')) {
        const snapshots = evidence?.snapshots ?? fs.readdirSync('.nyc_output')
            .filter(file => /^playwright-.*\.json$/.test(file)).map(file => path.join('.nyc_output', file));
        for (const file of snapshots) actual.merge(JSON.parse(fs.readFileSync(file)));
    }
    const baseline = createCoverageMap(javascriptBaseline(run));
    const scope = preparedJson('coverage/javascript-scope.json', run.javascriptScopeHash, 'JavaScript scope');
    if (scope.run !== run.id) throw new Error('JavaScript scope belongs to another run');
    // Also discard excluded records left by older instrumentation or coverage plugins.
    actual.filter(file => !isCoverageExcluded(file));
    baseline.filter(file => !isCoverageExcluded(file));
    // Zero counters captured DURING instrumentation include JS never loaded by a test.
    // Merging these cannot invent a hit, including when no scoped script was loaded.
    const inventory = new Set(baseline.files());
    const observed = new Set(actual.files());
    for (const file of observed) {
        if (!inventory.has(file)) throw new Error(`Browser coverage outside the discovered scope: ${file}`);
        for (const key of ['statementMap', 'fnMap', 'branchMap']) {
            if (JSON.stringify(actual.fileCoverageFor(file).data[key]) !== JSON.stringify(baseline.fileCoverageFor(file).data[key])) {
                throw new Error(`Browser JavaScript instrumentation is stale: ${file}`);
            }
        }
    }
    for (const file of scope.requiredExecuted) {
        const source = path.resolve('src', file);
        if (!observed.has(source) || !Object.values(actual.fileCoverageFor(source).s).some(count => count > 0)) {
            throw new Error(`Required JavaScript asset did not execute: ${file}`);
        }
    }
    baseline.merge(actual);
    fs.mkdirSync('.nyc_output', {recursive: true});
    fs.writeFileSync('.nyc_output/out.json', JSON.stringify(baseline));
    const entries = new Map(scope.included.map(entry => [entry.coveragePath, entry]));
    const maps = Object.fromEntries(['all', 'application', 'libraries'].map(group => [group, createCoverageMap({})]));
    for (const file of baseline.files()) {
        const entry = entries.get(file);
        if (!entry) throw new Error(`Missing JavaScript scope entry: ${file}`);
        const data = {...baseline.fileCoverageFor(file).toJSON(), path: path.resolve('src', entry.path)};
        for (const group of ['all', entry.group]) maps[group].addFileCoverage(structuredClone(data));
    }
    const groups = {};
    const readSource = createSourceReader(process.cwd(), 'coverage');
    for (const [group, coverageMap] of Object.entries(maps)) {
        const dir = group === 'all' ? 'coverage/js' : `coverage/js-${group}`;
        const context = createContext({dir, coverageMap, sourceFinder: file => fs.readFileSync(file, 'utf8')});
        for (const reporter of ['json', 'json-summary', ...(group === 'all' ? ['text-summary'] : [])]) reports.create(reporter).execute(context);
        groups[group] = coverageMap.getCoverageSummary().toJSON();
        writeJavascript(dir, coverageMap, groups[group], group, readSource);
    }
    fs.writeFileSync('coverage/javascript-summary.json', JSON.stringify({run: run.id, metric: 'statements', groups,
        excluded: scope.excluded}, null, 2));
    return {total: groups.all};
}

function reportTemplates(evidence) {
    const manifest = preparedJson('coverage/template-manifest.json', run.templateManifestHash, 'Template manifest');
    const records = readRecords('coverage/raw/templates').filter(record => !evidence?.skipped.has(record.attempt));
    if (evidence && records.some(record => !evidence.attempts.size || (record.attempt != null && !evidence.attempts.has(record.attempt)))) {
        throw new Error('Template record does not belong to a current browser attempt');
    }
    const templates = writeTemplates('coverage/templates', merge(manifest, records));
    fs.writeFileSync('coverage/templates/coverage-summary.json', `${JSON.stringify(templates, null, 2)}\n`);
    const count = (covered, total) => total ? `${covered}/${total}` : 'N/A';
    if (templates.status === 'inventory_only') console.log(inventoryNote);
    const {lines, statements, summary} = templates;
    console.log(`Template execution: ${count(lines.covered, lines.total)} lines; ${count(statements.covered, statements.total)} statements.`);
    console.log(`Template DOM coverage: ${count(summary.covered, summary.eligible)}; ${summary.unsupported} unsupported. Report: coverage/templates/index.html`);
    return templates;
}

// Keep each successful export even if a different collector fails. Never infer
// success from files left by an earlier reporting attempt.
const failures = [], reasons = [];
// Keep fixed diagnostics for the shard checker. Input errors may contain
// private data, including snippets of a malformed record.
const safeReasons = new Set([
    'Browser instrumentation changed during collection', 'JavaScript baseline changed during collection',
    'JavaScript baseline contains non-zero counters', 'JavaScript scope changed during collection',
    'No Cypress test was executed', 'No Playwright test was executed', 'Invalid template hit record',
    'Template manifest changed during collection', 'Template record does not belong to a current browser attempt'
]);
function attempt(label, report) {
    try { return report(); }
    catch (error) {
        failures.push(error);
        reasons.push(safeReasons.has(error.message) ? error.message + '.' : `Failed to verify ${label}.`);
    }
}

if (run.incomplete) checkSources(run);
attempt('browser instrumentation', () => checkBrowserRuntime(run));
const evidence = workflow && !failures.length ? attempt('browser attempts', () => browserEvidence(run.id, runner)) : undefined;
const runtimeValid = failures.length === 0;
const js = runtimeValid ? attempt('JavaScript coverage', () => reportJavascript(evidence)) : undefined;
const templates = runtimeValid ? attempt('template coverage', () => reportTemplates(evidence)) : undefined;
if (machine && (run.incomplete || failures.length)) {
    if (!run.incomplete) checkSources(run);
    const {writeDatabase} = require('./report-database.cjs');
    const {templateLimitations} = require('./report-index.cjs');
    const php = run.incomplete?.php || run.incomplete?.phpCollection ? undefined : attempt('PHP coverage', () => read('php/coverage-summary.json'));
    if (php || js || templates || fs.existsSync('coverage/report.sqlite')) {
        attempt('coverage database', () => writeDatabase({run, partial: true, generatedAt: new Date().toISOString(), php, js, templates,
            templateLimitations: templates && templateLimitations(templates), measured: process.argv.includes('--measure')}));
    }
}
if (workflow) recordBrowserValidation(run, reasons);
if (failures.length === 1) throw failures[0];
if (failures.length) throw new AggregateError(failures, 'Coverage reports are incomplete');
