// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

// Test attempt records for per-test coverage attribution (docs/coverage.md#test-attempts).
// Each attempt of a test gets a random ID. Collectors store only that ID; the test identity
// is written once, here.
const fs = require('node:fs');
const path = require('node:path');
const {randomBytes} = require('node:crypto');
const {mergeCounters} = require('./javascript-attempts.cjs');

const directory = 'coverage/raw/attempts';
const javascriptDirectory = 'coverage/raw/javascript-attempts';
const runners = ['cypress', 'playwright', 'cli'];
const isAttemptId = id => typeof id === 'string' && /^[a-f0-9]{32}$/.test(id);

// Test files are identified relative to the project root in every runner and every record, with
// forward slashes, whatever the runner's own root (for example a Playwright testDir) is.
function projectPath(file, root = process.cwd()) {
    return path.relative(root, path.resolve(root, file)).split(path.sep).join('/');
}

function newAttemptId() {
    return randomBytes(16).toString('hex');
}

function attemptFile(id) {
    if (!isAttemptId(id)) throw new Error('Invalid test attempt ID');
    return path.join(directory, `${id}.json`);
}

function playwrightSnapshot(id) {
    return `.nyc_output/playwright-${id}.json`;
}

// Runtime skips can leave context teardown records even though the runner
// excludes those tests from the result. Attribution must use the same rule.
function skippedBrowserAttempt(attempt) {
    return attempt.runner !== 'cli' && ['skipped', 'pending'].includes(attempt.outcome);
}

// Cypress starts its attempt in the browser. For Playwright the context writes
// a snapshot even when no scoped script ran. Only read this run's snapshots.
function browserEvidence(run, runner) {
    const attempts = new Set(), skipped = new Set(), snapshots = [];
    for (const file of fs.existsSync(directory) ? fs.readdirSync(directory) : []) {
        const id = path.basename(file, '.json');
        if (!isAttemptId(id) || file !== `${id}.json`) continue;
        const attempt = JSON.parse(fs.readFileSync(attemptFile(id), 'utf8'));
        if (attempt.id !== id || attempt.run !== run || attempt.runner !== runner || !attempt.finishedAt) continue;
        if (skippedBrowserAttempt(attempt)) skipped.add(id);
        if (!['passed', 'failed', 'timedOut', 'interrupted'].includes(attempt.outcome)) continue;
        attempts.add(id);
        if (runner === 'playwright' && fs.existsSync(playwrightSnapshot(id))) snapshots.push(playwrightSnapshot(id));
    }
    return {attempts, skipped, snapshots};
}

// `test` is the title path below the spec, so retries of one test share it.
function startAttempt({id, runner, spec, test, retry = 0, project = null, worker = null}) {
    if (!runners.includes(runner)) throw new Error(`Unknown runner: ${runner}`);
    if (typeof spec !== 'string' || !spec || !Array.isArray(test) || !test.length || !test.every(title => typeof title === 'string')) {
        throw new Error('A test attempt needs its spec and title path');
    }
    if (!Number.isInteger(retry) || retry < 0) throw new Error('Invalid retry number');
    const run = JSON.parse(fs.readFileSync('coverage/run.json', 'utf8')).id;
    fs.mkdirSync(directory, {recursive: true});
    fs.writeFileSync(attemptFile(id), JSON.stringify({run, id, runner, spec, test, retry, project, worker,
        startedAt: new Date().toISOString(), finishedAt: null, outcome: null}), {flag: 'wx'});
    return null;
}

// The outcome is the runner's own state of this attempt, for example passed, failed, pending (Cypress),
// timedOut, skipped or interrupted (Playwright).
function finishAttempt({id, outcome}) {
    if (typeof outcome !== 'string' || !outcome) throw new Error('A finished attempt needs its outcome');
    const file = attemptFile(id);
    const attempt = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (attempt.finishedAt) throw new Error('This test attempt has already finished');
    fs.writeFileSync(file, JSON.stringify({...attempt, finishedAt: new Date().toISOString(), outcome}));
    return null;
}

// Adds sparse JavaScript counters (bin/javascript-attempts.cjs) to the attempt's own file.
// The aggregate JavaScript report keeps its separate input and is not changed.
function recordJavascript({id, counters}) {
    const attempt = JSON.parse(fs.readFileSync(attemptFile(id), 'utf8'));
    if (attempt.finishedAt) throw new Error('This test attempt has already finished');
    if (!Object.keys(counters).length) return null;
    const file = path.join(javascriptDirectory, `${id}.json`);
    fs.mkdirSync(javascriptDirectory, {recursive: true});
    const recorded = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
    fs.writeFileSync(file, JSON.stringify(mergeCounters(recorded, counters)));
    return null;
}

module.exports = {newAttemptId, isAttemptId, projectPath, startAttempt, finishAttempt, recordJavascript,
    playwrightSnapshot, skippedBrowserAttempt, browserEvidence};
