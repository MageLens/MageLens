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

// Cypress combines every page before the attempt's outcome is known. Remove
// only skipped pages, keeping shared setup and overlapping hits from other tests.
function excludeSkippedPages(actual, skipped) {
    const invalid = () => { throw new Error('Invalid skipped JavaScript counters'); };
    const subtract = (total, count) => {
        if (!Number.isSafeInteger(total) || !Number.isSafeInteger(count) || count < 0 || count > total) invalid();
        return total - count;
    };
    for (const id of skipped) {
        const file = `coverage/raw/javascript-attempts/${id}.json`;
        if (!fs.existsSync(file)) continue; // An attempt without hits has no sparse counters.
        for (const [script, hit] of Object.entries(JSON.parse(fs.readFileSync(file)))) {
            if (isCoverageExcluded(script)) continue;
            const data = actual.fileCoverageFor(script);
            for (const type of ['s', 'f']) {
                for (const [unit, count] of Object.entries(hit[type] ?? {})) {
                    data[type][unit] = subtract(data[type][unit], count);
                }
            }
            for (const [unit, counts] of Object.entries(hit.b ?? {})) {
                const totals = data.b[unit];
                if (!Array.isArray(counts) || !Array.isArray(totals) || counts.length !== totals.length) invalid();
                counts.forEach((count, index) => { totals[index] = subtract(totals[index], count); });
            }
        }
    }
}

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
    if (runner === 'cypress' && evidence) excludeSkippedPages(actual, evidence.skipped);
    for (const file of scope.requiredExecuted) {
        const source = path.resolve('src', file);
        if (!observed.has(source) || !Object.values(actual.fileCoverageFor(source).s).some(count => count > 0)) {
            throw new Error(`Required JavaScript asset did not execute: ${file}`);
        }
    }
    baseline.merge(actual);
    // Keep the original Cypress input intact for diagnostics and repeat reports.
    if (!workflow || runner === 'playwright') {
        fs.mkdirSync('.nyc_output', {recursive: true});
        fs.writeFileSync('.nyc_output/out.json', JSON.stringify(baseline));
    }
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
    'Original sources changed during instrumentation', 'Invalid skipped JavaScript counters',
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

if (workflow) attempt('original sources', () => checkSources(run));
const phpSourcesValid = !failures.length || failures[0].browserAssetsOnly;
attempt('browser instrumentation', () => checkBrowserRuntime(run));
const evidence = workflow && !failures.length ? attempt('browser attempts', () => browserEvidence(run.id, runner)) : undefined;
const runtimeValid = failures.length === 0;
const js = runtimeValid ? attempt('JavaScript coverage', () => reportJavascript(evidence)) : undefined;
const templates = runtimeValid ? attempt('template coverage', () => reportTemplates(evidence)) : undefined;
// A rejected collector can have partial exports or pages from an earlier
// report. Keep its raw evidence and any independently verified collector.
if (!js || !templates) {
    const rejected = ['.site', 'index.html', 'summary.json', 'combined', 'badges', 'attribution', 'tests'];
    if (!js) rejected.push('js', 'js-application', 'js-libraries', 'javascript-summary.json');
    if (!templates) rejected.push('templates');
    for (const name of rejected) {
        attempt('report cleanup', () => fs.rmSync('coverage/' + name, {recursive: true, force: true}));
    }
}
const databaseExists = fs.existsSync('coverage/report.sqlite');
if ((machine || databaseExists) && (run.incomplete || failures.length)) {
    const {writeDatabase} = require('./report-database.cjs');
    const {templateLimitations} = require('./report-index.cjs');
    const php = phpSourcesValid && !run.incomplete?.php && !run.incomplete?.phpCollection
        ? attempt('PHP coverage', () => read('php/coverage-summary.json')) : undefined;
    if (php || js || templates || databaseExists) {
        attempt('coverage database', () => writeDatabase({run, partial: true, generatedAt: new Date().toISOString(), php, js, templates,
            templateLimitations: templates && templateLimitations(templates), measured: process.argv.includes('--measure')}));
    }
}
if (workflow) recordBrowserValidation(run, reasons);
if (failures.length === 1) throw failures[0];
if (failures.length) throw new AggregateError(failures, 'Coverage reports are incomplete');
