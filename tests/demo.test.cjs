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
const {verifySampleRelease} = require('./demo/verify-sample-release.cjs');

const commit = 'a'.repeat(40);
const cases = ['luma-cypress', 'luma-playwright', 'hyva-cypress', 'hyva-playwright'];

const pins = require(projectFile('docker/demo.lock.json'));
const revisions = {magelens: {repository: 'MageLens/MageLens', commit}, pins};

function journeys(status = 'passed') {
    return pins.journeys.map((title, index) => ({title, status: index === 1 ? status : 'passed'}));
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
    fs.writeFileSync(path.join(source, 'demo-result.json'), JSON.stringify({commit, theme, runner, run: name,
        browser: 'chrome', coverage, revisions, tests: journeys(status)}));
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
    assert.match(result.stderr, /All demo journeys must pass/);
    assert.equal(fs.existsSync(path.join(directory, 'site')), false);
});

test('verification reads an existing release and resolves both lightweight and annotated tags', () => {
    const {repository, commit, tag} = pins.samples;
    const ref = `refs/tags/${tag}`;
    const release = {tagName: tag, isDraft: false, publishedAt: '2026-12-12T12:00:00Z'};
    function verify(refs, metadata = release) {
        verifySampleRelease(pins.samples, (command, args) => {
            if (command === 'gh') {
                assert.deepEqual(args, ['release', 'view', tag, '--repo', repository, '--json', 'tagName,isDraft,publishedAt']);
                return JSON.stringify(metadata);
            }
            assert.equal(command, 'git');
            assert.deepEqual(args, ['ls-remote', '--exit-code', '--tags', `https://github.com/${repository}.git`, ref, `${ref}^{}`]);
            return refs;
        });
    }
    verify(`${commit}\t${ref}\n`);
    verify(`${'b'.repeat(40)}\t${ref}\n${commit}\t${ref}^{}\n`);
    assert.throws(() => verify(`${'b'.repeat(40)}\t${ref}\n`), /resolves to .* expected/);
    assert.throws(() => verify(`${commit}\t${ref}\n`, {...release, isDraft: true}), /Publish .* before qualifying/);
    assert.throws(() => verifySampleRelease(pins.samples, () => { throw new Error('release not found'); }), /release not found/);
});

test('a qualification retry records the same pinned release using only the new attempt reports', t => {
    const directory = workspace(t);
    function qualify(attempt) {
        const output = path.join(directory, `demo-combination-${attempt}.json`);
        const result = spawnSync(process.execPath, [path.join(__dirname, 'demo/qualify.cjs'),
            directory, output, commit, '42', String(attempt)], {encoding: 'utf8'});
        return {...result, output};
    }
    for (const name of cases) report(directory, name, 1);
    const initial = qualify(1);
    assert.equal(initial.status, 0, initial.stderr);
    const original = fs.readFileSync(initial.output, 'utf8');
    const manifest = JSON.parse(original);
    assert.deepEqual(manifest, {...revisions, qualification: {run: '42', attempt: 1, cases: cases.map(name => {
        const [theme, runner] = name.split('-');
        return {theme, runner, browser: 'chrome', passed: pins.journeys.length};
    })}});

    report(directory, 'hyva-cypress', 2);
    const partial = qualify(2);
    assert.notEqual(partial.status, 0);
    assert.match(partial.stderr, /missing reports from attempt 2/);
    assert.equal(fs.existsSync(partial.output), false);

    for (const name of cases.filter(name => name !== 'hyva-cypress')) report(directory, name, 2);
    const retry = qualify(2);
    assert.equal(retry.status, 0, retry.stderr);
    assert.deepEqual(JSON.parse(fs.readFileSync(retry.output, 'utf8')),
        {...manifest, qualification: {...manifest.qualification, attempt: 2}});
    assert.equal(fs.readFileSync(initial.output, 'utf8'), original);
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
    const receipt = path.join(directory, 'demo-install.json');
    fs.writeFileSync(receipt, JSON.stringify(revisions));
    function verify(counters, status = 'passed', coverageOutcome = 'success') {
        write('playwright-results.json', {run: 'demo', totalPassed: pins.journeys.length - Number(status !== 'passed'),
            totalTests: pins.journeys.length, tests: journeys(status)});
        write('php/line-coverage.json', Object.fromEntries(controllerFiles.map(file => [file, counters])));
        return spawnSync(process.execPath, [
            path.join(__dirname, 'demo/verify-report.cjs'), coverage, output, 'playwright', 'luma', commit, coverageOutcome, receipt
        ], {encoding: 'utf8'});
    }
    const resultFile = path.join(output, 'demo-result.json');
    const noHits = [0, 0, 0, 0];
    const passingJourney = verify(noHits);
    assert.equal(passingJourney.status, 0, passingJourney.stderr);

    fs.writeFileSync(receipt, JSON.stringify({...revisions, magelens: {...revisions.magelens, commit: 'b'.repeat(40)}}));
    const mismatchedRevision = verify(noHits);
    assert.notEqual(mismatchedRevision.status, 0);
    assert.equal(fs.existsSync(resultFile), false);
    fs.writeFileSync(receipt, JSON.stringify(revisions));

    const mismatchedOutcome = verify(noHits, 'failed');
    assert.notEqual(mismatchedOutcome.status, 0);
    assert.match(mismatchedOutcome.stderr, /All demo journeys must pass/);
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
    assert.match(reports, /\.\/install\.sh .*\n\s+read -r theme runner platform installed_php/);
    assert.doesNotMatch(reports, /fixtures\.cjs|demo-fixtures|SAMPLE_HTML_VALIDATION|n98-magerun2/);
    assert.match(reports, /if: .*steps\.coverage\.outcome == 'failure'/);
    assert.match(reports, /if: .*steps\.verify\.outcome == 'success'/);
    assert.match(reports, /\npermissions:\n  contents: read\n/);
    const qualificationJob = reports.split('\n  qualify:\n')[1];
    assert.match(qualificationJob, /needs: report/);
    assert.match(qualificationJob, /pattern: demo-report-\*-attempt-\$\{\{ github\.run_attempt \}\}/);
    assert.match(qualificationJob, /name: demo-qualification-attempt-\$\{\{ github\.run_attempt \}\}/);

    const publisher = fs.readFileSync(path.join(__dirname, '../.github/workflows/demo-publish.yml'), 'utf8');
    assert.match(publisher, /if: .*needs\.reports\.result == 'failure'/);
    assert.match(publisher, /on:\n  workflow_call:/);
    assert.doesNotMatch(publisher, /^  push:/m);
    assert.match(publisher, /release-sha: \$\{\{ inputs\.release-sha \}\}/);
    assert.match(publisher, /Verify the MageLens prerelease before deployment/);

    const release = fs.readFileSync(path.join(__dirname, '../.github/workflows/release.yml'), 'utf8');
    const demo = release.split('\n  demo:\n')[1];
    assert.match(demo, /needs: \[prepare, publish\]/);
    assert.match(demo, /needs\.publish\.outputs\.prerelease == 'true' \|\| needs\.prepare\.outputs\.prerelease == 'true'/);
    assert.match(demo, /uses: \.\/\.github\/workflows\/demo-publish\.yml/);
});

test('demo previews run for main and demo pin updates and ignore run-ci labels', () => {
    const {decide} = require('./demo/trigger.cjs');
    const pr = (action, base, extra = {}) => ({action, pull_request: {base: {ref: base}}, ...extra});
    const run = (event, eventName = 'pull_request', releaseSha, hasPinChange) => decide(eventName, event, releaseSha, hasPinChange).run;
    for (const action of ['opened', 'reopened', 'synchronize']) {
        assert.equal(run(pr(action, 'main')), true, `${action} to main`);
        assert.equal(run(pr(action, 'release/next')), false, `${action} to release/next without a pin update`);
        assert.equal(run(pr(action, 'release/next'), 'pull_request', undefined, () => true), true,
            `${action} to release/next with a pin update`);
    }
    for (const base of ['main', 'release/next']) {
        assert.equal(run(pr('labeled', base, {label: {name: 'run-ci'}})), false);
    }
    assert.equal(run(pr('synchronize', 'release/next', {
        pull_request: {base: {ref: 'release/next'}, labels: [{name: 'run-ci'}]}
    })), false, 'A saved run-ci label must not start demo previews on new commits');
    assert.equal(run(pr('edited', 'main', {changes: {base: {ref: {from: 'release/next'}}}})), true);
    assert.equal(run(pr('edited', 'release/next', {changes: {base: {ref: {from: 'main'}}}})), false);
    assert.equal(run(pr('edited', 'main', {changes: {title: {from: 'Old'}}})), false);
    assert.equal(run(pr('edited', 'release/next', {changes: {title: {from: 'Old'}}}),
        'pull_request', undefined, () => true), false);
    assert.equal(run(pr('closed', 'main')), false);
    assert.equal(run({ref: 'refs/heads/main'}, 'push'), false);
    assert.equal(run({}, 'workflow_dispatch'), false);
    assert.equal(run({}, 'workflow_dispatch', commit), true, 'Prepare reports for a published MageLens prerelease');
});

test('demo report trigger writes its decision for the report jobs', t => {
    const directory = workspace(t);
    const event = path.join(directory, 'event.json'), output = path.join(directory, 'output');
    fs.writeFileSync(event, JSON.stringify({action: 'synchronize', pull_request: {base: {ref: 'release/next'}}}));
    const git = (...args) => execFileSync('git', args, {cwd: directory, stdio: 'pipe'});
    git('init', '--quiet');
    git('config', 'user.name', 'MageLens');
    git('config', 'user.email', 'tests@example.com');
    git('commit', '--quiet', '--allow-empty', '-m', 'Base');
    git('commit', '--quiet', '--allow-empty', '-m', 'Unrelated change');
    const check = (expected, message) => {
        fs.writeFileSync(output, '');
        const result = spawnSync(process.execPath, [path.join(__dirname, 'demo/trigger.cjs')], {
            cwd: directory, encoding: 'utf8',
            env: {...process.env, GITHUB_EVENT_NAME: 'pull_request', GITHUB_EVENT_PATH: event, GITHUB_OUTPUT: output}
        });
        assert.equal(result.status, 0, result.stderr);
        assert.equal(fs.readFileSync(output, 'utf8'), `run=${expected}\n`);
        assert.match(result.stdout, message);
    };
    check(false, /Skipping demo reports: .*without a qualifying change/);
    fs.mkdirSync(path.join(directory, 'compose/docker'), {recursive: true});
    fs.writeFileSync(path.join(directory, 'compose/docker/demo.lock.json'), JSON.stringify(pins));
    git('add', 'compose/docker/demo.lock.json');
    git('commit', '--quiet', '-m', 'Add demo pins');
    check(true, /Preparing demo reports: the pull request updates the demo pins/);
    fs.mkdirSync(path.join(directory, 'compose/bin'));
    fs.writeFileSync(path.join(directory, 'compose/bin/install-demo'), 'prepare_demo_fixtures');
    git('add', 'compose/bin/install-demo');
    git('commit', '--quiet', '-m', 'Change demo installer only');
    check(true, /Preparing demo reports: .*installer/);

    const workflow = fs.readFileSync(path.join(__dirname, '../.github/workflows/demo-reports.yml'), 'utf8');
    const on = workflow.split('\non:\n')[1].split('\npermissions:')[0];
    assert.match(on, /branches: \[main, release\/next\]/);
    assert.doesNotMatch(on, /^  push:/m);
    assert.match(on, /types: \[opened, reopened, synchronize, edited\]/);
    assert.doesNotMatch(on, /paths/, 'a path filter would skip mandatory runs for pull requests to main');
    const triggerJob = workflow.split('\n  trigger:\n')[1].split('\n  report:\n')[0];
    assert.match(triggerJob, /outputs:\n\s+run: \$\{\{ steps\.decide\.outputs\.run \}\}/);
    assert.match(triggerJob, /sparse-checkout: \|\n\s+\/tests\/demo\/\n/, 'the trigger job checks out its script');
    assert.match(triggerJob, /- id: decide\n[\s\S]*run: node tests\/demo\/trigger\.cjs/);
    assert.match(triggerJob, /if: steps\.decide\.outputs\.run == 'true'[\s\S]*run: node tests\/demo\/verify-sample-release\.cjs/);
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
    const {samples, blog} = pins;
    function write(file, contents, options) {
        fs.mkdirSync(path.dirname(file), {recursive: true});
        fs.writeFileSync(file, contents, options);
    }
    write(path.join(module, '.magelens-demo'), blog.commit + '\n');
    fs.mkdirSync(path.join(directory, '.runtime'));
    write(path.join(module, 'Test/Playwright/support.js'), 'user helper');
    write(path.join(module, 'Test/Playwright/custom.spec.js'), 'user spec');
    for (const [file, contents] of [
        ['Playwright/blog.spec.js', 'sample spec'],
        ['Playwright/runner.cjs', 'sample helper'],
        ['Playwright/playwright.config.cjs', 'sample config'],
        ['Playwright/package.json', '{}'],
        ['Playwright/package-lock.json', '{}'],
        ['Playwright/fixtures.cjs', 'Playwright sample fixtures']
    ]) write(path.join(directory, 'sample/Test', file), contents);

    const archive = path.join(directory, 'sample.tar.gz');
    execFileSync('tar', ['-czf', archive, '-C', directory, 'sample']);
    write(path.join(directory, 'commands/wget'), '#!/bin/sh\ncp "$SAMPLE_ARCHIVE" "$2"\n', {mode: 0o755});
    const install = () => spawnSync('bash', ['-euc', `
        source "$1"
        dc() { printf '%s %s %s\\n' "$SAMPLE_SHA" "$BLOG_SHA" "$BLOG_VERSION"; }
        say() { :; }
        apply_demo_blog_patch() { :; }
        download_with_retry() { "$@"; }
        fail() { echo "$*" >&2; exit 1; }
        install_demo
    `, 'bash', helper], {
        cwd: directory, encoding: 'utf8',
        env: {...process.env, MAGELENS_RUNNER: 'playwright', SAMPLE_ARCHIVE: archive,
            SAMPLE_SHA: samples.commit, BLOG_SHA: blog.commit, BLOG_VERSION: blog.version, PATH: `${directory}/commands:${process.env.PATH}`}
    });
    const result = install();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(fs.readFileSync(path.join(module, 'Test/Playwright/blog.spec.js'), 'utf8'), 'sample spec');
    assert.equal(fs.readFileSync(path.join(module, 'Test/Playwright/fixtures.cjs'), 'utf8'), 'Playwright sample fixtures');
    assert.equal(fs.readFileSync(path.join(module, 'Test/Playwright/support.js'), 'utf8'), 'user helper');
    assert.equal(fs.readFileSync(path.join(module, 'Test/Playwright/custom.spec.js'), 'utf8'), 'user spec');

    const fixture = path.join(module, 'Test/Playwright/fixtures.cjs');
    write(fixture, 'custom fixtures');
    const changed = install();
    assert.notEqual(changed.status, 0);
    assert.match(changed.stderr, /differs from SampleTests/);
    assert.equal(fs.readFileSync(fixture, 'utf8'), 'custom fixtures');
    assert.equal(fs.readdirSync(path.join(directory, '.runtime')).length, 0);
});

function demoInstaller(t) {
    const directory = workspace(t);
    const file = name => path.join(directory, name);
    fs.mkdirSync(file('bin'));
    for (const name of ['install.sh', 'dependencies.yaml', 'bin/common', 'bin/install', 'bin/install-demo',
        'bin/application-domain', 'bin/environment', 'bin/project.cjs', 'bin/dependencies']) {
        fs.copyFileSync(projectFile(name), file(name));
    }
    // Exercise the public installer and its service wrappers with a disposable shop.
    fs.writeFileSync(file('bin/compose-project'), 'resolve_compose_project() { :; }; verify_compose_project_checkout() { :; }; save_compose_project() { :; }');
    fs.writeFileSync(file('bin/sync-runner-dependencies'), 'bootstrap_image=test');
    for (const name of ['expose-tools', 'prepare-images', 'clinotty', 'setup-composer-auth']) {
        fs.writeFileSync(file('bin/' + name), '#!/bin/sh\nexit 0\n', {mode: 0o755});
    }
    fs.writeFileSync(file('bin/n98-magerun2'), '#!/bin/sh\ntest "$MAGELENS_MAGERUN_PREPARE" = 1 && touch prepared\n', {mode: 0o755});
    fs.appendFileSync(file('bin/install-demo'), '\ninstall_demo() { :; }\nresolve_demo_dependencies() { :; }\n');
    fs.appendFileSync(file('bin/common'), `
preflight() { :; }
git() { :; }
dc() {
    case "$*" in
        *"app sh -c curl"*) touch ready ;;
        *"base-url.sh --print") echo https://shop.test:8443/ ;;
        *"app cat /etc/nginx/certs/nginx.crt") echo local-ca ;;
        *fixtures.cjs)
            [[ -f ready && -f prepared && ! -e .runtime/installed && "$(cat)" == local-ca ]] || return 1
            echo "$*" >> seeders
            printf '%s' "$SEED_OUTPUT"
            [[ "$SEED_STATUS" == 0 ]] ;;
        *"runner node -e"*"readDemoBlog"*) shift 3; "$@" ;;
    esac
}
`);
    const blog = {path: '/blog', warmupPaths: ['/blog', '/blog/audit'],
        admin: {path: '/admin', username: 'editor', password: 'private-value'},
        invalidMarkup: {path: '/blog/audit', title: 'Audit', body: 'Example'}};
    const output = JSON.stringify({Magefan_Blog: blog});
    function install(flags, data = output, status = 0) {
        const result = spawnSync('./install.sh', ['--container-only', ...flags, 'shop.test'], {
            cwd: directory, encoding: 'utf8',
            env: {...process.env, MAGENTO_ADMIN_USER: 'store-admin', SEED_OUTPUT: data, SEED_STATUS: String(status)}
        });
        assert.doesNotMatch(result.stdout + result.stderr, /private-value|local-ca/);
        assert.equal(fs.existsSync(file('.runtime/workflow.lock')), false);
        assert.deepEqual(fs.readdirSync(file('.runtime')).filter(name => /^demo-fixtures\.(?!json$)/.test(name)), []);
        return result;
    }
    return {file, install, output, blog, fixtures: file('.runtime/demo-fixtures.json')};
}

for (const name of cases) test(`${name}: --demo prepares the selected suite after readiness on install and reinstall`, t => {
    const {file, install, fixtures, output} = demoInstaller(t);
    const [theme, runner] = name.split('-');
    const flags = ['--demo', '--mageos'];
    if (theme === 'hyva') flags.push('--hyva');
    if (runner === 'playwright') flags.push('--playwright');
    for (let attempt = 1; attempt <= 2; attempt++) {
        const result = install(flags);
        assert.equal(result.status, 0, result.stderr);
        assert.match(result.stdout, /MageLens is ready[\s\S]*Run .\/bin\/run-coverage/);
        assert.equal(fs.readFileSync(fixtures, 'utf8'), output);
        assert.equal(fs.statSync(fixtures).mode & 0o077, 0);
        const calls = fs.readFileSync(file('seeders'), 'utf8').trim().split('\n');
        assert.equal(calls.length, attempt);
        const call = calls.at(-1);
        assert.match(call, /MAGENTO_BASE_URL=https:\/\/shop.test:8443\/ .*MAGENTO_DB_HOST=db .*MAGENTO_CA_FILE=-/);
        assert.match(call, /MAGENTO_ADMIN_USER=store-admin .*SAMPLE_HTML_VALIDATION=1/);
        assert.ok(call.endsWith(`phpfpm node /source/app/code/Magefan/Blog/Test/${runner === 'playwright' ? 'Playwright' : 'Cypress'}/fixtures.cjs`));
        fs.unlinkSync(file('ready'));
        fs.unlinkSync(file('prepared'));
    }
});

test('failed or incomplete seeding never publishes partial data or marks the demo ready and can be retried', t => {
    const {file, install, fixtures, output, blog} = demoInstaller(t);
    for (const [data, status] of [[output, 1], ['', 0], ['{"private-value":', 0], ['{}', 0],
        [JSON.stringify({Magefan_Blog: {...blog, invalidMarkup: undefined}}), 0],
        [JSON.stringify({Magefan_Blog: {...blog, warmupPaths: [...blog.warmupPaths, '//other.test']}}), 0]]) {
        const result = install(['--demo'], data, status);
        assert.equal(result.status, 1, result.stderr);
        assert.match(result.stderr, /Blog sample data.*install.sh --demo/);
        assert.doesNotMatch(result.stdout, /MageLens is ready/);
        assert.equal(fs.existsSync(file('.runtime/installed')), false);
        assert.equal(fs.existsSync(fixtures), false);
    }
    const recovered = install(['--demo']);
    assert.equal(recovered.status, 0, recovered.stderr);
    assert.equal(install(['--demo'], 'partial', 1).status, 1);
    assert.equal(fs.existsSync(file('.runtime/installed')), false);
    assert.equal(fs.readFileSync(fixtures, 'utf8'), output);
});

test('standard installation leaves sample data alone', t => {
    const {file, install, fixtures} = demoInstaller(t);
    const result = install([]);
    assert.equal(result.status, 0, result.stderr);
    for (const target of [file('prepared'), file('seeders'), fixtures]) assert.equal(fs.existsSync(target), false);
});
