// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const assert = require('node:assert/strict');
const {execFileSync, spawnSync} = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {test} = require('node:test');
const {projectFile} = require('./project-path.cjs');
const {controllerFiles} = require('./demo/coverage.cjs');

const commit = 'a'.repeat(40);
const cases = ['luma-cypress', 'luma-playwright', 'hyva-cypress', 'hyva-playwright'];

function journeys(status = 'passed') {
    return [
        {title: 'lets a reader open a published article from the blog', status: 'passed'},
        {title: 'filters category articles and keeps unpublished content private', status}
    ];
}

function workspace(t) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'magelens-demo-check-'));
    t.after(() => fs.rmSync(directory, {recursive: true, force: true}));
    return directory;
}

function report(directory, name, attempt, status = 'passed') {
    const [theme, runner] = name.split('-');
    const source = path.join(directory, `demo-report-${name}-attempt-${attempt}`);
    fs.mkdirSync(source, {recursive: true});
    fs.writeFileSync(path.join(source, 'index.html'), '<h1>Coverage</h1>');
    const coverage = {covered: 0, total: 8, percent: '0.00',
        controllers: controllerFiles.map(file => ({file, covered: 0, total: 4}))};
    fs.writeFileSync(path.join(source, 'demo-result.json'), JSON.stringify({commit, theme, runner, run: name, coverage, tests: journeys(status)}));
    fs.writeFileSync(path.join(source, 'summary.json'), JSON.stringify({run: name}));
    return source;
}

function assemble(directory, matrixResult = 'success') {
    return spawnSync(process.execPath, [
        path.join(__dirname, 'demo/assemble-site.cjs'), directory, path.join(directory, 'site'), commit, '2', matrixResult
    ], {encoding: 'utf8'});
}

test('successful demo publication requires all four reports from the current attempt', t => {
    const directory = workspace(t);
    for (const name of cases) report(directory, name, 1);
    report(directory, 'luma-playwright', 2);
    const partial = assemble(directory);
    assert.notEqual(partial.status, 0);
    assert.match(partial.stderr, /Successful demo matrix is missing reports from attempt 2/);
    assert.equal(fs.existsSync(path.join(directory, 'site')), false);

    for (const name of cases.filter(name => name !== 'luma-playwright')) report(directory, name, 2);
    const complete = assemble(directory);
    assert.equal(complete.status, 0, complete.stderr);
    const published = JSON.parse(fs.readFileSync(path.join(directory, 'site/publication.json'), 'utf8'));
    assert.deepEqual(published, {commit, cases, matrixResult: 'success'});
});

test('a successful matrix cannot publish a failed journey', t => {
    const directory = workspace(t);
    for (const name of cases) report(directory, name, 2, name === 'hyva-playwright' ? 'failed' : 'passed');
    const result = assemble(directory);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Both demo journeys must pass/);
    assert.equal(fs.existsSync(path.join(directory, 'site')), false);
});

test('a failed journey with zero coverage can be staged and published for the current attempt', t => {
    const directory = workspace(t);
    const coverage = path.join(directory, 'coverage');
    const output = report(directory, 'luma-playwright', 2);
    function write(file, value) {
        const target = path.join(coverage, file);
        fs.mkdirSync(path.dirname(target), {recursive: true});
        fs.writeFileSync(target, JSON.stringify(value));
    }
    write('run.json', {id: 'demo', runner: 'playwright'});
    write('.site/summary.json', {run: 'demo'});
    function verify(counters, status = 'passed', coverageOutcome = 'success') {
        write('playwright-results.json', {run: 'demo', totalPassed: status === 'passed' ? 2 : 1,
            totalTests: 2, tests: journeys(status)});
        write('php/line-coverage.json', Object.fromEntries(controllerFiles.map(file => [file, counters])));
        return spawnSync(process.execPath, [
            path.join(__dirname, 'demo/verify-report.cjs'), coverage, output, 'playwright', 'luma', commit, coverageOutcome
        ], {encoding: 'utf8'});
    }
    const resultFile = path.join(output, 'demo-result.json');
    const noHits = [0, 0, 0, 0];
    const passingJourney = verify(noHits);
    assert.equal(passingJourney.status, 0, passingJourney.stderr);

    const mismatchedOutcome = verify(noHits, 'failed');
    assert.notEqual(mismatchedOutcome.status, 0);
    assert.match(mismatchedOutcome.stderr, /Both demo journeys must pass/);
    assert.equal(fs.existsSync(resultFile), false);

    const verified = verify(noHits, 'failed', 'failure');
    assert.equal(verified.status, 0, verified.stderr);
    fs.copyFileSync(path.join(coverage, '.site/summary.json'), path.join(output, 'summary.json'));
    report(directory, 'hyva-cypress', 2);
    report(directory, 'luma-cypress', 1);

    const publication = assemble(directory, 'failure');
    assert.equal(publication.status, 0, publication.stderr);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(directory, 'site/publication.json'), 'utf8')), {
        commit, cases: ['luma-playwright', 'hyva-cypress'], matrixResult: 'failure'
    });
    const published = JSON.parse(fs.readFileSync(path.join(directory, 'site/luma-playwright/demo-result.json'), 'utf8'));
    assert.equal(published.tests[1].status, 'failed');
    assert.equal(published.coverage.covered, 0);
    assert.equal(published.coverage.percent, '0.00');
    assert.match(fs.readFileSync(path.join(directory, 'site/index.html'), 'utf8'), /demo jobs failed/);
});

test('demo workflows verify failed runs without making CI successful', () => {
    const reports = fs.readFileSync(path.join(__dirname, '../.github/workflows/demo-reports.yml'), 'utf8');
    const coverageStep = reports.split('id: coverage')[1].split('id: verify')[0];
    assert.match(coverageStep, /run: \.\/bin\/run-coverage/);
    assert.doesNotMatch(coverageStep, /continue-on-error/);
    assert.match(reports, /if: .*steps\.coverage\.outcome == 'failure'/);
    assert.match(reports, /if: .*steps\.verify\.outcome == 'success'/);

    const publisher = fs.readFileSync(path.join(__dirname, '../.github/workflows/demo-publish.yml'), 'utf8');
    assert.match(publisher, /if: .*needs\.reports\.result == 'failure'/);
});

test('demo reports run for every pull request to main and for other pull requests only with run-ci', () => {
    const {decide} = require('./demo/trigger.cjs');
    const pr = (action, base, labels = [], extra = {}) => ({action, ...extra,
        pull_request: {base: {ref: base}, labels: labels.map(name => ({name}))}});
    const run = (event, eventName = 'pull_request') => decide(eventName, event).run;
    for (const action of ['opened', 'reopened', 'synchronize']) {
        assert.equal(run(pr(action, 'main')), true, `${action} to main without run-ci`);
        assert.equal(run(pr(action, 'main', ['run-ci'])), true, `${action} to main with run-ci`);
        assert.equal(run(pr(action, 'release/next')), false, `${action} to release/next without run-ci`);
        assert.equal(run(pr(action, 'release/next', ['bug'])), false, `${action} to release/next with another label`);
        assert.equal(run(pr(action, 'release/next', ['bug', 'run-ci'])), true, `${action} to release/next with run-ci`);
    }
    // Adding run-ci starts a run without a new commit; any other label never does.
    assert.equal(run(pr('labeled', 'release/next', ['run-ci'], {label: {name: 'run-ci'}})), true);
    assert.equal(run(pr('labeled', 'main', ['run-ci'], {label: {name: 'run-ci'}})), true);
    assert.equal(run(pr('labeled', 'release/next', ['run-ci', 'bug'], {label: {name: 'bug'}})), false);
    assert.equal(run(pr('labeled', 'main', ['bug'], {label: {name: 'bug'}})), false);
    // Retargeting decides by the new base; other edits never start a run.
    const retarget = {changes: {base: {ref: {from: 'release/next'}}}};
    assert.equal(run(pr('edited', 'main', [], retarget)), true);
    assert.equal(run(pr('edited', 'feature/x', [], retarget)), false);
    assert.equal(run(pr('edited', 'feature/x', ['run-ci'], retarget)), true);
    assert.equal(run(pr('edited', 'main', [], {changes: {title: {from: 'Old'}}})), false);
    assert.equal(run(pr('closed', 'main')), false);
    // The publishing workflow calls this one after a push to main, without pull request data.
    assert.equal(run({ref: 'refs/heads/main'}, 'push'), true);
});

test('demo report trigger writes its decision for the report jobs', t => {
    const directory = workspace(t);
    const event = path.join(directory, 'event.json'), output = path.join(directory, 'output');
    fs.writeFileSync(event, JSON.stringify({action: 'labeled', label: {name: 'bug'},
        pull_request: {base: {ref: 'release/next'}, labels: [{name: 'bug'}]}}));
    const result = spawnSync(process.execPath, [path.join(__dirname, 'demo/trigger.cjs')], {encoding: 'utf8',
        env: {...process.env, GITHUB_EVENT_NAME: 'pull_request', GITHUB_EVENT_PATH: event, GITHUB_OUTPUT: output}});
    assert.equal(result.status, 0, result.stderr);
    assert.equal(fs.readFileSync(output, 'utf8'), 'run=false\n');
    assert.match(result.stdout, /Skipping demo reports: the added label bug is not run-ci\./);

    const workflow = fs.readFileSync(path.join(__dirname, '../.github/workflows/demo-reports.yml'), 'utf8');
    const on = workflow.split('\non:\n')[1].split('\npermissions:')[0];
    assert.match(on, /types: \[opened, reopened, synchronize, labeled, edited\]/);
    assert.doesNotMatch(on, /paths/, 'a path filter would skip mandatory runs for pull requests to main');
    const triggerJob = workflow.split('\n  trigger:\n')[1].split('\n  report:\n')[0];
    assert.match(triggerJob, /outputs:\n\s+run: \$\{\{ steps\.decide\.outputs\.run \}\}/);
    assert.match(triggerJob, /sparse-checkout: tests\/demo\n/, 'the trigger job checks out its script');
    assert.match(triggerJob, /- id: decide\n\s+run: node tests\/demo\/trigger\.cjs/);
    const reportJob = workflow.split('\n  report:\n')[1];
    assert.match(reportJob, /needs: trigger\n\s+if: \$\{\{ needs\.trigger\.outputs\.run == 'true' \}\}/);
    // Only jobs that run may cancel a running preparation, and matrix jobs must not cancel each other.
    assert.equal(workflow.split('\njobs:')[0].includes('concurrency'), false);
    assert.match(reportJob, /concurrency:\n\s+group: .*\$\{\{ matrix\.theme \}\}-\$\{\{ matrix\.runner \}\}\n\s+cancel-in-progress: true/);
});

test('Pages assembly rejects a receipt with invalid coverage counts', t => {
    const directory = workspace(t);
    const receipt = path.join(report(directory, 'luma-playwright', 2), 'demo-result.json');
    const resultData = JSON.parse(fs.readFileSync(receipt, 'utf8'));
    resultData.coverage.controllers[0].covered = 5;
    fs.writeFileSync(receipt, JSON.stringify(resultData));
    const result = assemble(directory, 'failure');
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Invalid covered line count/);
    assert.equal(fs.existsSync(path.join(directory, 'site')), false);
});

test('demo reinstall restores a removed spec and preserves existing user files', t => {
    const directory = workspace(t);
    const module = path.join(directory, 'src/app/code/Magefan/Blog');
    const helper = projectFile('bin/install-demo');
    const source = fs.readFileSync(helper, 'utf8');
    const blog = source.match(/local blog_sha=([a-f0-9]+)/)[1];
    const samples = source.match(/local samples_sha=([a-f0-9]+)/)[1];
    function write(file, contents, options) {
        fs.mkdirSync(path.dirname(file), {recursive: true});
        fs.writeFileSync(file, contents, options);
    }
    write(path.join(module, '.magelens-demo'), blog + '\n');
    write(path.join(directory, '.runtime/demo-samples-playwright'), samples + '\n');
    write(path.join(module, 'Test/Playwright/support.js'), 'user helper');
    write(path.join(module, 'Test/Playwright/custom.spec.js'), 'user spec');
    for (const [file, contents] of [
        ['Playwright/blog.spec.js', 'sample spec'],
        ['Playwright/support.js', 'sample helper'],
        ['Playwright/fixtures.cjs', 'Playwright sample fixtures']
    ]) write(path.join(directory, 'sample/Test', file), contents);

    const archive = path.join(directory, 'sample.tar.gz');
    execFileSync('tar', ['-czf', archive, '-C', directory, 'sample']);
    write(path.join(directory, 'commands/wget'), '#!/bin/sh\ncp "$SAMPLE_ARCHIVE" "$2"\n', {mode: 0o755});
    const result = spawnSync('bash', ['-euc', `
        source "$1"
        apply_demo_blog_patch() { :; }
        download_with_retry() { "$@"; }
        fail() { echo "$*" >&2; exit 1; }
        install_demo
    `, 'bash', helper], {
        cwd: directory, encoding: 'utf8',
        env: {...process.env, MAGELENS_RUNNER: 'playwright', SAMPLE_ARCHIVE: archive, PATH: `${directory}/commands:${process.env.PATH}`}
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(fs.readFileSync(path.join(module, 'Test/Playwright/blog.spec.js'), 'utf8'), 'sample spec');
    assert.equal(fs.readFileSync(path.join(module, 'Test/Playwright/fixtures.cjs'), 'utf8'), 'Playwright sample fixtures');
    assert.equal(fs.readFileSync(path.join(module, 'Test/Playwright/support.js'), 'utf8'), 'user helper');
    assert.equal(fs.readFileSync(path.join(module, 'Test/Playwright/custom.spec.js'), 'utf8'), 'user spec');
});
