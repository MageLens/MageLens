// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {projectFile, projectRoot} = require('../project-path.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const {browserTitles, cliTitles, verifyScenarios} = require('../verify-scenarios.cjs');
const {cases} = require('./cases.cjs');
const {validateSnapshot, compareThemes} = require('./report-equivalence.cjs');
const {snapshotFile, xmlFile, readProjection} = require('./report-artifact.cjs');
const {provenance} = require(projectFile('docker/runner/cypress-source/provenance.cjs'));
const {configuration: previewConfiguration, verifyEvidence: verifyPreviewEvidence} = require('./dependency-previews.cjs');
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
function verifyCase(entry, evidence, directory, context) {
    verifyPreviewEvidence(context.previews || {}, evidence.dependencyPreviews || {});
    for (const key of ['id', 'os', 'platform', 'theme', 'runner']) assert.equal(evidence[key], entry[key], key);
    assert.equal(evidence.sha, context.sha, 'Wrong commit');
    assert.equal(evidence.workflowRun, context.run, 'Wrong workflow run');
    assert.equal(evidence.attempt, context.attempt, 'Stale artifact from an earlier attempt');
    assert.equal(evidence.host, {'ubuntu-latest': 'Linux', 'macos-26-intel': 'macOS', 'windows-latest': 'Windows'}[entry.os]);
    assert.ok(evidence.image && evidence.imageVersion && evidence.architecture, 'Missing runner provenance');
    assert.equal(evidence.passed, true, 'Incomplete harness');
    assert.equal(evidence.feasibility?.passed, true, 'Host feasibility not proven');
    assert.equal(evidence.feasibility.sha, context.sha);
    for (const step of ['probe', 'resources', 'isolation', 'e2e', 'cleanup']) assert.equal(evidence.steps[step]?.outcome, 'success', step);
    assert.deepEqual(evidence.counts, {totalTests: browserTitles.length, totalPassed: browserTitles.length, totalFailed: 0, totalSkipped: 0, totalPending: 0});
    const run = read(path.join(directory, 'run.json'));
    const results = read(path.join(directory, `${entry.runner}-results.json`));
    const summary = read(path.join(directory, 'summary.json'));
    const installation = read(path.join(directory, 'installation.json'));
    assert.ok(run.id);
    assert.equal(run.runner, entry.runner);
    const mode = entry.debug ? {magelens: 'debug', magento: 'developer'} : {magelens: 'fast', magento: 'production'};
    const label = entry.debug ? 'Debug' : 'Fast';
    assert.equal(evidence.mode, mode.magento, `The case did not run in ${label} mode`);
    assert.deepEqual(run.mode, mode, `The report was not collected in ${label} mode`);
    assert.equal(results.run, run.id);
    assert.equal(summary.run, run.id);
    for (const key of ['platform', 'theme', 'runner']) assert.equal(installation[key], entry[key]);
    const pins = Object.fromEntries([...fs.readFileSync(path.join(projectRoot(process.cwd()), 'dependencies.yaml'), 'utf8').matchAll(/^(\w+): "([^"]+)"$/gm)].map(m => [m[1], m[2]]));
    assert.deepEqual(evidence.dependencies, pins, 'Dependency provenance differs');
    assert.deepEqual(results.browser, {name: entry.runner === 'cypress' ? 'chrome-for-testing' : 'chrome', version: pins.CHROME_VERSION}, 'Wrong or missing Chrome browser');
    assert.deepEqual(evidence.browser, results.browser, 'Browser evidence differs');
    if (entry.runner === 'cypress') {
        assert.deepEqual(installation.runnerBuild, provenance(evidence.architecture), 'Wrong or missing Cypress source build');
        const cookies = read(path.join(directory, 'cypress-runner-results.json'));
        assert.deepEqual(cookies, {browserName: 'chrome-for-testing', browserVersion: pins.CHROME_VERSION,
            cypressVersion: pins.CYPRESS_VERSION, totalTests: 11, totalPassed: 11, totalFailed: 0, totalSkipped: 0, totalPending: 0,
            build: installation.runnerBuild}, 'Incomplete runner regressions or stale source build');
    }
    const phpImage = pins[entry.php === '8.4' ? 'PHP_IMAGE_84' : 'PHP_IMAGE'];
    assert.equal(installation.phpVersion, phpImage.match(/^php:([^-]+)-fpm-bookworm/)[1], 'Wrong PHP runtime');
    assert.equal(installation.version, pins[entry.platform === 'mageos' ? 'MAGEOS_VERSION' : 'MAGENTO_VERSION']);
    for (const type of ['php', 'js', 'templates', 'xml']) {
        const percent = summary.metrics[type]?.percent;
        assert.ok(Number.isFinite(percent) && percent >= 0 && percent <= 100, `Invalid ${type} summary`);
    }
    assert.ok(Object.keys(read(path.join(directory, 'php/line-coverage.json'))).length, 'Missing PHP coverage');
    assert.ok(Object.keys(read(path.join(directory, 'js/coverage-final.json'))).length, 'Missing JavaScript coverage');
    assert.ok(read(path.join(directory, 'templates/coverage-summary.json')).templates.length, 'Missing template coverage');
    const complete = readProjection(directory, snapshotFile);
    validateSnapshot(complete, run.id, summary);
    assert.deepEqual(readProjection(directory, xmlFile), complete.xml, 'Incomplete XML report projection');
    verifyScenarios(directory);
    return run.id;
}
function gate() {
    const root = process.argv[2] || 'ci-artifacts';
    const needs = JSON.parse(process.env.CI_NEEDS);
    const errors = [];
    for (const name of ['static', 'integration', 'copyright', 'e2e', 'magento', 'debug', 'images', 'warden', 'ddev']) {
        if (needs[name]?.result !== 'success') errors.push(`${name}: ${needs[name]?.result || 'missing'}`);
    }
    const reports = [], themeReports = [], runIds = new Set();
    const previews = previewConfiguration();
    let previewProvenance;
    const debugCase = cases.find(entry => entry.id === 'ubuntu-latest-mageos-luma-playwright');
    for (const entry of [...cases, {...debugCase, debug: true}]) {
        const name = entry.debug ? `${entry.id}-debug` : entry.id;
        try {
            const artifact = `case-${name}-attempt-${process.env.GITHUB_RUN_ATTEMPT}`;
            const directory = path.join(root, artifact, 'coverage');
            const evidence = read(path.join(root, artifact, 'evidence.json'));
            const id = verifyCase(entry, evidence, directory,
                {sha: process.env.CI_SHA, run: process.env.GITHUB_RUN_ID, attempt: process.env.GITHUB_RUN_ATTEMPT, previews});
            if (previewProvenance === undefined) previewProvenance = evidence.dependencyPreviews || {};
            else assert.deepEqual(evidence.dependencyPreviews || {}, previewProvenance, 'Cases tested different library sources or archives');
            assert.ok(!runIds.has(id), 'Duplicate collection run ID');
            // Debug has its own mode-sensitive expectations and is outside the eight-way comparison.
            if (entry.debug) continue;
            runIds.add(id);
            themeReports.push({...entry, snapshot: readProjection(directory, snapshotFile)});
            reports.push(directory);
        } catch (error) { errors.push(`${name}: ${error.message}`); }
    }
    if (reports.length === cases.length) {
        try {
            execFileSync(process.execPath, [path.join(__dirname, '..', 'compare-matrix.cjs'), ...reports], {stdio: 'inherit',
                env: {...process.env, MAGELENS_MATRIX_REPORT: 'ci-gate/matrix-comparison.json'}});
        } catch { errors.push('Complete matrix coverage comparison failed'); }
    } else errors.push(`Matrix comparison incomplete: ${reports.length}/${cases.length} reports`);
    fs.mkdirSync('ci-gate', {recursive: true});
    const themes = compareThemes(themeReports, cases);
    fs.writeFileSync('ci-gate/theme-report-comparison.json', JSON.stringify(themes, null, 2) + '\n');
    errors.push(...themes.errors);
    const report = {sha: process.env.CI_SHA, workflowRun: process.env.GITHUB_RUN_ID, attempt: process.env.GITHUB_RUN_ATTEMPT,
        dependencyPreviews: previews,
        expectedCases: cases.length, completedCases: runIds.size, expectedAcceptanceTests: cases.length * browserTitles.length, expectedCliTests: cases.length * cliTitles.length, themeReportsEqual: themes.passed, passed: errors.length === 0, errors};
    fs.writeFileSync('ci-gate/qualification.json', JSON.stringify(report, null, 2) + '\n');
    const summary = `${report.passed ? 'PASS' : 'INCOMPLETE'}: ${runIds.size}/${cases.length} complete cases; ${report.expectedAcceptanceTests} browser and ${report.expectedCliTests} CLI acceptance tests required.\n${errors.join('\n')}`;
    console.log(summary);
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## Required CI gate\n\n${summary}\n`);
    process.exitCode = report.passed ? 0 : 1;
}
module.exports = {verifyCase};
if (require.main === module) gate();
