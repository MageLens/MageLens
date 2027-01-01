// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

// Two Playwright tests run in two workers at the same time and each keeps its own
// PHP requests (#72). `run` executes them during an active collection run;
// `verify` checks the attempt records and PHP records after collection stopped.
const {jsonReader} = require('@magelens/core/shared-coverage/v1/data');
const {projectFile} = require('./project-path.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');

const project = path.resolve('.runtime/parallel-attempts');
const names = ['first', 'second'];

function run() {
    fs.rmSync(project, {recursive: true, force: true});
    fs.mkdirSync(project, {recursive: true});
    const support = JSON.stringify(projectFile('playwright/support.cjs'));
    fs.writeFileSync(path.join(project, 'playwright.config.cjs'), `module.exports = {
        testDir: ${JSON.stringify(project)},
        testMatch: ['parallel.spec.cjs'],
        outputDir: ${JSON.stringify(path.join(project, 'artifacts'))},
        workers: 2,
        retries: 0,
        timeout: 60000,
        reporter: [['list']],
        use: {browserName: 'chromium', channel: 'chrome', baseURL: process.env.PLAYWRIGHT_BASE_URL || process.env.CYPRESS_BASE_URL,
            ignoreHTTPSErrors: true, headless: false}
    };\n`);
    // Each test announces itself and waits for the other before its request, so both
    // attempts run at the same time. PHP-FPM serves one request at a time
    // (pm.max_children = 1), so the second request waits for the first.
    fs.writeFileSync(path.join(project, 'parallel.spec.cjs'), `
const fs = require('node:fs');
const path = require('node:path');
const {test, expect} = require(${support});
test.describe.configure({mode: 'parallel'});
for (const name of ${JSON.stringify(names)}) {
    test(name, async ({page}) => {
        fs.writeFileSync(path.join(${JSON.stringify(project)}, name + '.ready'), '');
        await expect.poll(() => ${JSON.stringify(names)}.every(other => fs.existsSync(path.join(${JSON.stringify(project)}, other + '.ready'))),
            {timeout: 30000}).toBe(true);
        const response = await page.goto('/coverageprobe/index/late?parallel=' + name);
        expect(await response.text()).toBe('late');
    });
}
`);
    const result = spawnSync(process.execPath, [require.resolve('@playwright/test/cli'), 'test', `--config=${path.join(project, 'playwright.config.cjs')}`],
        {stdio: 'inherit'});
    if (result.error) throw result.error;
    assert.equal(result.status, 0, 'The parallel Playwright tests failed');
}

function verify() {
    const read = jsonReader('coverage');
    const {id: runId} = read('run.json');
    const attempts = fs.readdirSync('coverage/raw/attempts').map(file => read(`raw/attempts/${file}`))
        .filter(attempt => attempt.spec.endsWith('parallel.spec.cjs'));
    assert.deepEqual(attempts.map(attempt => attempt.test.at(-1)).sort(), names, 'Each parallel test needs one attempt');
    for (const attempt of attempts) assert.equal(attempt.outcome, 'passed');
    assert.notEqual(attempts[0].worker, attempts[1].worker, 'The tests must run in different workers');
    const requests = fs.readdirSync(`coverage/raw/php/${runId}`).filter(file => file.endsWith('.json'))
        .map(file => read(`raw/php/${runId}/${file}`));
    const spans = names.map(name => {
        const owned = requests.filter(request => request.uri?.startsWith(`/coverageprobe/index/late?parallel=${name}`));
        assert.equal(owned.length, 1, `Missing the request of the ${name} test`);
        const attempt = attempts.find(candidate => candidate.test.at(-1) === name);
        assert.equal(owned[0].attempt, attempt.id, `The ${name} request belongs to another attempt`);
        return [Date.parse(attempt.startedAt), Date.parse(attempt.finishedAt)];
    });
    const [[firstStart, firstEnd], [secondStart, secondEnd]] = spans;
    assert.ok(firstStart < secondEnd && secondStart < firstEnd, `The attempts did not run at the same time: ${JSON.stringify(spans)}`);
    console.log('Verified that two Playwright tests running in parallel workers each own only their own PHP requests.');
}

const mode = process.argv[2];
if (mode === 'run') run();
else if (mode === 'verify') verify();
else throw new Error('Usage: node tests/verify-parallel-attempts.cjs run|verify');
