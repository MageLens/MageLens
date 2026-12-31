// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {readJson} = require('@magelens/core/shared-coverage/v1/data');
const fs = require('node:fs');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {isDeepStrictEqual} = require('node:util');
const {isCoverageId} = require('@magelens/core/browser-suite/v1');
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

function suiteOutcome(run, suite, results, exits, evidence) {
    return require('@magelens/core/coverage-command/v1').reportOutcome(run, suite, results, exits, {
        file: '.runtime/browser-spec-selection.json',
        executionCount() {
            // Expected Playwright failures can mask launch errors. Require collector evidence.
            evidence ??= browserEvidence(run.id, suite);
            return suite === 'playwright' ? evidence.snapshots.length : evidence.attempts.size;
        }
    });
}

// Project CI can run this before staging any shard's raw records. Inspect every
// named input, even when the first one failed. Never log the source maps or IDs.
function checkInputs(directories) {
    if (!directories.length) throw new Error('Expected the coverage directory of each shard.');
    const runs = new Set(), errors = [];
    let baseline;
    for (const directory of directories) {
        const read = file => {
            try { return readJson(path.join(directory, file)); }
            catch { throw new Error(`Incomplete coverage: missing or invalid ${file}`); }
        };
        try {
            const run = read('run.json');
            checkValidation(run);
            const summary = read('summary.json');
            const php = read('php/coverage-summary.json');
            if (!isCoverageId(run.id)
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
