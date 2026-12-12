// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const assert = require('node:assert/strict');
const {spawnSync} = require('node:child_process');
const {createHash} = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {test} = require('node:test');

const root = path.join(__dirname, '..');
const script = path.join(__dirname, 'demo/publish-release.sh');
const pins = require('../compose/docker/demo.lock.json');

function githubFixture() {
    const assert = require('node:assert/strict');
    const fs = require('node:fs');
    const path = require('node:path');
    const args = process.argv.slice(2);
    const stateFile = process.env.DEMO_RELEASE_TEST_STATE;
    const state = JSON.parse(fs.readFileSync(stateFile));
    const pins = JSON.parse(process.env.DEMO_RELEASE_TEST_PINS);
    const magelens = 'MageLens/MageLens';
    const commit = 'a'.repeat(40);
    const option = name => args[args.indexOf(name) + 1];
    const save = () => fs.writeFileSync(stateFile, JSON.stringify(state));
    const json = value => console.log(JSON.stringify(value));

    fs.appendFileSync(`${stateFile}.calls`, JSON.stringify(args.slice(0, 3)) + '\n');
    if (path.basename(process.argv[1]) === 'git') {
        assert.deepEqual(args.slice(0, 2), ['ls-remote', '--tags']);
        if (state.tag) console.log(`${pins.samples.commit}\trefs/tags/${pins.samples.tag}`);
        return;
    }

    const samplesCommand = args[0] === 'release' || args[1] === '--method' || args[1].startsWith('repos/MageLens/SampleTests/');
    assert.equal(process.env.GH_TOKEN, samplesCommand ? 'sample-tests-writer' : 'mage-lens-reader');
    if (args[0] === 'api') {
        const endpoint = args[1];
        if (/\/actions\/runs\//.test(endpoint)) {
            json({repository: {full_name: magelens}, head_repository: {full_name: magelens},
                path: '.github/workflows/demo-reports.yml', event: 'push', head_branch: 'demo-qualification/sample-tests',
                head_sha: commit, status: 'completed', conclusion: 'success', run_attempt: 1});
        } else if (endpoint.startsWith(`repos/${magelens}/contents/`)) {
            assert.equal(endpoint, `repos/${magelens}/contents/compose/docker/demo.lock.json?ref=${commit}`);
            console.log(Buffer.from(JSON.stringify(pins)).toString('base64'));
        } else if (endpoint === `repos/${magelens}`) {
            console.log('release/next');
        } else if (endpoint.includes('/compare/')) {
            assert.match(endpoint, /\.\.\.(?:main|release%2Fnext)$/);
            console.log(0);
        } else {
            assert.deepEqual(args.slice(1, 4), ['--method', 'POST', 'repos/MageLens/SampleTests/git/refs']);
            assert.ok(args.includes(`sha=${pins.samples.commit}`));
            state.tag = true;
            save();
        }
        return;
    }
    if (args[0] === 'run') {
        assert.deepEqual(args.slice(1, 5), ['download', args[2], '--repo', magelens]);
        if (state.reportsExpired) process.exit(1);
        assert.equal(option('--pattern'), 'demo-report-*-attempt-1');
        for (const [theme, runner] of [['luma', 'cypress'], ['luma', 'playwright'], ['hyva', 'cypress'], ['hyva', 'playwright']]) {
            const directory = path.join(option('--dir'), `demo-report-${theme}-${runner}-attempt-1`);
            fs.mkdirSync(directory, {recursive: true});
            fs.writeFileSync(path.join(directory, 'demo-result.json'), JSON.stringify({theme, runner, commit, browser: 'chrome',
                revisions: {magelens: {repository: magelens, commit}, pins},
                tests: pins.journeys.map(title => ({title, status: 'passed'}))}));
        }
        return;
    }

    assert.equal(args[0], 'release');
    assert.equal(args[2], pins.samples.tag);
    assert.equal(option('--repo'), 'MageLens/SampleTests');
    switch (args[1]) {
        case 'view':
            if (!state.release) process.exit(1);
            json({isDraft: state.release.draft, body: state.release.body,
                assets: state.manifest ? [{name: 'demo-combination.json', state: 'uploaded'}] : []});
            return;
        case 'create':
            assert.ok(state.tag && args.includes('--draft'));
            state.release = {draft: true, body: fs.readFileSync(option('--notes-file'), 'utf8')};
            break;
        case 'upload':
            assert.ok(state.release.draft && !state.manifest);
            state.manifest = fs.readFileSync(args[3], 'utf8');
            break;
        case 'download':
            fs.writeFileSync(option('--output'), state.manifest);
            return;
        case 'edit':
            assert.ok(state.release.draft);
            if (state.failPublish) process.exit(1);
            state.release = {draft: !args.includes('--draft=false'), body: fs.readFileSync(option('--notes-file'), 'utf8')};
            break;
        default: throw new Error(`Unexpected GitHub call: ${args.join(' ')}`);
    }
    save();
}

function fixture(t, state = {}) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'magelens-sample-release-'));
    t.after(() => fs.rmSync(directory, {recursive: true, force: true}));
    for (const command of ['gh', 'git']) {
        fs.writeFileSync(path.join(directory, command), `#!/usr/bin/env node\n(${githubFixture.toString()})();\n`, {mode: 0o755});
    }
    const stateFile = path.join(directory, 'state.json');
    const write = current => fs.writeFileSync(stateFile, JSON.stringify(current));
    const read = () => JSON.parse(fs.readFileSync(stateFile));
    const calls = () => fs.readFileSync(`${stateFile}.calls`, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    fs.writeFileSync(`${stateFile}.calls`, '');
    write(state);
    const run = (args, env = {}) => spawnSync('bash', [script, ...args], {encoding: 'utf8', env: {
        ...process.env, PATH: `${directory}:${process.env.PATH}`, DEMO_RELEASE_TEST_STATE: stateFile,
        DEMO_RELEASE_TEST_PINS: JSON.stringify(pins), GH_TOKEN: 'mage-lens-reader', GITHUB_ACTIONS: 'true',
        GITHUB_EVENT_NAME: 'workflow_dispatch',
        GITHUB_WORKFLOW_REF: 'MageLens/MageLens/.github/workflows/publish-sample-tests.yml@refs/heads/release/next',
        SAMPLETESTS_RELEASE_TOKEN: 'sample-tests-writer', ...env
    }});
    return {read, write, calls, run};
}

test('the MageLens workflow serializes SampleTests publication by the resolved tag', t => {
    const workflow = fs.readFileSync(path.join(root, '.github/workflows/publish-sample-tests.yml'), 'utf8');
    assert.match(workflow, /permissions:\n  actions: read\n  contents: read/);
    assert.match(workflow, /needs: resolve\n[\s\S]*?concurrency:\n      group: publish-demo-\$\{\{ needs\.resolve\.outputs\.tag \}\}\n      cancel-in-progress: false/);
    const demo = fixture(t);
    for (const run of ['41', '42']) {
        const result = demo.run(['resolve', run], {SAMPLETESTS_RELEASE_TOKEN: ''});
        assert.equal(result.status, 0, result.stderr);
        assert.equal(result.stdout.trim(), pins.samples.tag);
    }
    assert.equal(demo.calls().length, 4);
    const wrongQueue = demo.run(['publish', '41', 'v0.0.0']);
    assert.match(wrongQueue.stderr, /publishing job is queued for v0\.0\.0/);
    const wrongBranch = demo.run(['publish', '41', pins.samples.tag], {
        GITHUB_WORKFLOW_REF: 'MageLens/MageLens/.github/workflows/publish-sample-tests.yml@refs/heads/main'
    });
    assert.match(wrongBranch.stderr, /from the default branch/);
    assert.deepEqual(demo.read(), {});
    assert.ok(demo.calls().every(([command]) => command === 'api'));
});

test('a queued SampleTests retry verifies an uploaded manifest and preserves it after publication', t => {
    const demo = fixture(t, {failPublish: true});
    const first = demo.run(['publish', '41', pins.samples.tag]);
    assert.notEqual(first.status, 0, first.stderr);
    const draft = demo.read();
    assert.equal(draft.release.draft, true);
    assert.ok(draft.release.body.includes(createHash('sha256').update(draft.manifest).digest('hex')));

    demo.write({...draft, failPublish: false, reportsExpired: true});
    const beforeRetry = demo.calls().length;
    const retry = demo.run(['publish', '41', pins.samples.tag]);
    assert.equal(retry.status, 0, retry.stderr);
    assert.ok(demo.calls().slice(beforeRetry).every(([command, action]) => command !== 'run' && action !== 'upload'));
    const published = demo.read();
    assert.deepEqual(published.release, {...draft.release, draft: false});
    assert.equal(published.manifest, draft.manifest);

    const beforeOtherRun = demo.calls().length;
    const otherRun = demo.run(['publish', '42', pins.samples.tag]);
    assert.match(otherRun.stderr, /already published/);
    assert.deepEqual(demo.read(), published);
    assert.deepEqual(demo.calls().slice(beforeOtherRun).filter(([command]) => command === 'release'),
        [['release', 'view', pins.samples.tag]]);
});
