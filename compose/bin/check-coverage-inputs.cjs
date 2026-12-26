// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const fs = require('node:fs');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {isDeepStrictEqual} = require('node:util');
const {testOutcome} = require('./badges.cjs');
const {browserEvidence} = require('./test-attempts.cjs');

function checkValidation(run) {
    if (!run.incomplete) return;
    const reasons = ['php', 'xml', 'phpCollection', 'xmlCollection', 'browser'].map(gate => run.incomplete[gate]).filter(Boolean);
    throw new Error('Incomplete coverage: ' + reasons.join(' '));
}

// Only a successful browser recheck can clear its own failure. Preserve PHP
// and XML diagnostics when updating the private descriptor for the shard.
function recordBrowserValidation(run, reasons) {
    if (reasons.length) {
        run.incomplete ??= {};
        run.incomplete.browser = reasons.join(' ');
    } else {
        if (!run.incomplete?.browser) return;
        delete run.incomplete.browser;
        if (!Object.keys(run.incomplete).length) delete run.incomplete;
    }
    const temporary = `coverage/run-${randomUUID()}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify(run, null, 2), {flag: 'wx'});
    fs.renameSync(temporary, 'coverage/run.json');
}

function checkSources(run) {
    const {sourceHashes} = require('./prepare.cjs');
    const current = sourceHashes(run.roots);
    if (!isDeepStrictEqual(current, run.sources)) {
        const error = new Error('Original sources changed during instrumentation');
        // The private PHP report is still independent of JS and HTML edits.
        // PHTML, module definitions and unreadable trees cannot use this exception.
        const files = new Set([...Object.keys(run.sources), ...Object.keys(current)]);
        error.browserAssetsOnly = [...files].every(file => current[file] === run.sources[file] || /\.(js|html)$/.test(file));
        throw error;
    }
}

// A failed test provides coverage. A failed runner without an executed test cannot.
function suiteOutcome(run, suite, results, exits, evidence) {
    const name = {cypress: 'Cypress', playwright: 'Playwright', cli: 'CLI'}[suite];
    if (!name || results.run !== run.id || exits.run !== run.id) throw new Error('Suite results belong to another run');
    const outcome = testOutcome(results, {requireDetails: true});
    const failed = outcome.failed > 0;
    if (!Number.isInteger(exits[suite]) || (exits[suite] !== 0) !== failed || (outcome.status === 'failed') !== failed) {
        throw new Error(`The ${name} suite ended with exit status ${exits[suite]} and run status ${results.status ?? 'none'} but reported ${outcome.failed} failed tests`);
    }
    if (suite !== 'cli') {
        // Recheck the selection even when the suite already exited for a failed test.
        const {matchesSpecs} = require('@magelens/core/browser-suite/v1');
        const {readSpecSelection} = require('./project.cjs');
        if (results.schema !== 1 || results.runner !== suite) throw new Error('Unsupported browser results');
        const selected = readSpecSelection('.runtime/browser-spec-selection.json', suite);
        if (!matchesSpecs(results, selected)) throw new Error(`The full ${name} suite did not run`);
        const inconsistent = suite === 'cypress'
            ? results.specs.reduce((sum, spec) => sum + spec.tests, 0) !== results.totalTests
            : results.specs.length > results.totalTests;
        if (inconsistent) throw new Error(`The ${name} spec counts do not match the test results`);
        // An expected Playwright failure can count a launch error as a pass.
        evidence ??= browserEvidence(run.id, suite);
        const executed = suite === 'playwright' ? evidence.snapshots.length : evidence.attempts.size;
        if (!executed || !(outcome.passed + outcome.failed)) throw new Error(`No ${name} test was executed`);
    }
    return outcome;
}

// Project CI can run this before staging any shard's raw records. Inspect every
// named input, even when the first one failed. Never log the source maps or IDs.
function checkInputs(directories) {
    if (!directories.length) throw new Error('Expected the coverage directory of each shard.');
    const runs = new Set(), errors = [];
    let baseline;
    for (const directory of directories) {
        const read = file => {
            try { return JSON.parse(fs.readFileSync(path.join(directory, file), 'utf8')); }
            catch { throw new Error(`Incomplete coverage: missing or invalid ${file}`); }
        };
        try {
            const run = read('run.json');
            checkValidation(run);
            const summary = read('summary.json');
            const php = read('php/coverage-summary.json');
            if (typeof run.id !== 'string' || !/^[\da-f]{32}$/.test(run.id)
                || summary.run !== run.id || php.run !== run.id || runs.has(run.id)) {
                throw new Error('Missing, stale or duplicate coverage run.');
            }
            runs.add(run.id);
            const digest = value => typeof value === 'string' && /^[\da-f]{64}$/.test(value);
            if (!digest(php.deploymentId) || !run.sources || !Object.keys(run.sources).length
                || !Object.entries(run.sources).every(([file, hash]) => file.startsWith('src/') && digest(hash))) {
                throw new Error('Missing or invalid source or deployment identity.');
            }
            const identity = {sources: run.sources, deployment: php.deploymentId};
            baseline ??= identity;
            if (!isDeepStrictEqual(baseline, identity)) throw new Error('Incompatible source or deployment identity.');
        } catch (error) {
            errors.push(`${directory}: ${error.message}`);
        }
    }
    if (errors.length) throw new Error(errors.join('\n'));
}

if (require.main === module) {
    try { checkInputs(process.argv.slice(2)); }
    catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}

module.exports = {checkValidation, recordBrowserValidation, checkSources, suiteOutcome};
