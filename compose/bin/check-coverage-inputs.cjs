// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const fs = require('node:fs');
const path = require('node:path');
const {isDeepStrictEqual} = require('node:util');
const {testOutcome} = require('./badges.cjs');
const {hasBrowserAttempt} = require('./test-attempts.cjs');

function checkValidation(run) {
    if (!run.incomplete) return;
    const reasons = ['php', 'xml', 'phpCollection', 'xmlCollection'].map(gate => run.incomplete[gate]).filter(Boolean);
    throw new Error('Incomplete coverage: ' + reasons.join(' '));
}

function checkSources(run) {
    const {sourceHashes} = require('./prepare.cjs');
    if (!isDeepStrictEqual(sourceHashes(run.roots), run.sources)) {
        throw new Error('Original sources changed during instrumentation');
    }
}

// A failed test provides coverage. A failed runner without an executed test cannot.
function suiteOutcome(run, suite, results, exits) {
    const name = {cypress: 'Cypress', playwright: 'Playwright', cli: 'CLI'}[suite];
    if (!name || results.run !== run.id || exits.run !== run.id) throw new Error('Suite results belong to another run');
    const outcome = testOutcome(results);
    const failed = outcome.failed > 0;
    if (!Number.isInteger(exits[suite]) || (exits[suite] !== 0) !== failed || (outcome.status === 'failed') !== failed) {
        throw new Error(`The ${name} suite ended with exit status ${exits[suite]} and run status ${results.status ?? 'none'} but reported ${outcome.failed} failed tests`);
    }
    if (suite !== 'cli' && !outcome.passed && (!failed || !hasBrowserAttempt(run.id, suite))) {
        throw new Error(`No ${name} test was executed`);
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

module.exports = {checkValidation, checkSources, suiteOutcome};
