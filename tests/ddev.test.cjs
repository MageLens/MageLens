// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {execFileSync, spawn, spawnSync} = require('node:child_process');
const {once} = require('node:events');
const {setTimeout: delay} = require('node:timers/promises');
const {overlay} = require('../compose/docker/ddev/overlay.cjs');

test('DDEV web serves disposable source and static files and loads the coverage scope for FPM and CLI', () => {
    const workspace = '/work/magelens';
    const source = '/shop';
    const {services} = overlay({workspace, source, runner: 'runner:1', browser: 'playwright', inputs: [], url: 'https://shop.ddev.site:30001/',
        uid: 501, gid: 20, name: 'shop', phpVersion: '8.4'}, ['app/code/Example/Module']);
    assert.deepEqual(Object.keys(services), ['web', 'runner']);
    const byTarget = Object.fromEntries(services.web.volumes.map(v => [v.target, v]));
    assert.equal(byTarget['/var/www/html/app/code/Example/Module'].source, workspace + '/.runtime/app/code/Example/Module');
    assert.equal(byTarget['/var/www/html/app/code/Example/Module'].read_only, true);
    assert.equal(byTarget['/var/www/html/pub/static'].source, workspace + '/.runtime/ddev-session/assets/pub/static');
    assert.equal(byTarget['/var/www/html/var/view_preprocessed'].source, workspace + '/.runtime/ddev-session/assets/var/view_preprocessed');
    for (const sapi of ['fpm', 'cli']) {
        assert.equal(byTarget[`/etc/php/8.4/${sapi}/conf.d/zzz-magelens-scope.ini`].source, workspace + '/.runtime/coverage.ini');
    }
    assert.ok(!services.web.volumes.some(v => v.target.startsWith('/etc/php.d')));
    assert.equal(byTarget['/usr/local/etc/php/conf.d/zzz-magelens-scope.ini'].source, workspace + '/.runtime/coverage.ini');
    assert.ok(!services.web.volumes.some(v => v.source.includes('warden-session')));
    assert.equal(byTarget['/coverage'].read_only, false);
});

test('the DDEV runner belongs to the project and reaches the store through the DDEV router', () => {
    const {services: {runner}} = overlay({workspace: '/work/magelens', source: '/shop', runner: 'runner:1', browser: 'playwright', inputs: [],
        url: 'https://shop.ddev.site:30001/', uid: 501, gid: 20, name: 'shop', phpVersion: '8.4'}, []);
    assert.equal(runner.container_name, 'ddev-shop-runner');
    assert.deepEqual(runner.labels, {'com.ddev.site-name': 'shop', 'com.ddev.approot': '/shop', 'org.magelens.workspace': '/work/magelens'});
    assert.equal(runner.extra_hosts, undefined);
    assert.equal(runner.image, 'runner:1');
    assert.equal(runner.environment.PLAYWRIGHT_BASE_URL, 'https://shop.ddev.site:30001/');
    assert.equal(runner.volumes.find(v => v.target === '/workspace/src').read_only, true);
});

test('the DDEV runner service runs the selected browser runner, Playwright by default', () => {
    const selected = (...args) => execFileSync('bash', ['-ec', `
        source bin/common
        source bin/adapter-arguments
        parse_adapter_arguments usage /shop "$@"
        printf '%s' "$MAGELENS_STORE_RUNNER"
    `, 'bash', ...args], {cwd: path.resolve(__dirname, '../compose'), encoding: 'utf8'});
    const options = {workspace: '/work/magelens', source: '/shop', runner: 'runner:1', browser: selected(),
        inputs: ['cypress', 'cypress.config.cjs', 'qa [apps]'],
        url: 'https://shop.ddev.site:30001/', uid: 501, gid: 20, name: 'shop', phpVersion: '8.4'};
    assert.equal(overlay(options, []).services.runner.environment.MAGELENS_RUNNER, 'playwright');
    const {environment} = overlay({...options, browser: selected('--cypress')}, []).services.runner;
    assert.equal(environment.MAGELENS_RUNNER, 'cypress');
    assert.equal(environment.CYPRESS_BASE_URL, 'https://shop.ddev.site:30001/');
    const {volumes} = overlay({...options, browser: 'cypress'}, []).services.runner;
    assert.equal(volumes.find(volume => volume.target === '/workspace/qa [apps]').read_only, true);
    assert.deepEqual(volumes.find(volume => volume.target === '/workspace/cypress.config.cjs'), {type: 'bind',
        source: '/work/magelens/cypress.config.cjs', target: '/workspace/cypress.config.cjs', read_only: true, bind: {create_host_path: false}});
    // Cypress writes failure screenshots and downloads under the read-only cypress/ mount. Every runner can write
    // there, so preparation can clear screenshots a previous Cypress run left in the same checkout.
    for (const runner of [overlay(options, []).services.runner, overlay({...options, browser: 'cypress'}, []).services.runner]) {
        assert.equal(runner.volumes.find(volume => volume.target === '/workspace/cypress').read_only, true);
        for (const directory of ['cypress/screenshots', 'cypress/downloads']) {
            assert.deepEqual(runner.volumes.find(volume => volume.target === '/workspace/' + directory), {type: 'bind',
                source: '/work/magelens/' + directory, target: '/workspace/' + directory, read_only: false,
                bind: {create_host_path: false}});
        }
    }
});

test('ddev-coverage rejects a relative project path and unknown options before touching the project', () => {
    const command = path.resolve(__dirname, '../compose/bin/ddev-coverage');
    for (const args of [[], ['shop'], ['/shop', '--start'], ['/shop', '--restore', 'extra'], ['/shop', '--cypress', '--restore'],
        ['/shop', '--restore', '--cypress'], ['/shop', '--cypress', '--cypress'], ['/shop', '--cypress', '--include-machine-report', 'extra']]) {
        const result = spawnSync(command, args, {encoding: 'utf8', env: {...process.env, PATH: '/usr/bin:/bin'}});
        assert.equal(result.status, 1, args.join(' '));
        assert.match(result.stderr, /Usage: bin\/ddev-coverage/);
    }
});

function launcherFixture(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ddev-coverage-'));
    t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
    const workspace = path.join(dir, 'workspace[1]');
    const project = path.join(dir, 'shop');
    const runtime = path.join(workspace, '.runtime');
    const session = path.join(runtime, 'ddev-session');
    const workflow = path.join(runtime, 'workflow.lock');
    const lease = path.join(project, '.magelens-coverage.lock');
    const overlay = path.join(project, '.ddev/docker-compose.magelens.yaml');
    const projectOverride = path.join(project, '.ddev/docker-compose.override.yaml');
    const overrideContents = 'services:\n  web:\n    build:\n      args:\n        MAGELENS_TEST_OVERRIDE: preserve\n';
    const trace = path.join(dir, 'trace');
    const original = 'sha256:' + 'a'.repeat(64);
    for (const file of ['dependencies.yaml', 'bin/common', 'bin/dependencies', 'bin/coverage-cleanup', 'bin/host-process', 'bin/adapter-arguments',
        'bin/ddev-coverage', 'bin/run-coverage', 'docker/warden/runner-image',
        'docker/ddev/Dockerfile', 'docker/php/storefront-ready.sh', 'docker/php/store-preflight.php',
        ...['fetch-php-coverage.sh', 'coverage.ini', 'collect.php', 'php-layout-compatibility.php',
            'collection.php', 'opentelemetry-receiver-filter.patch'].map(file => 'docker/php/' + file)]) {
        const target = path.join(workspace, file);
        fs.mkdirSync(path.dirname(target), {recursive: true});
        fs.copyFileSync(path.resolve(__dirname, '../compose', file), target);
    }
    fs.mkdirSync(runtime);
    fs.mkdirSync(path.join(project, '.ddev/web-build'), {recursive: true});
    fs.mkdirSync(path.join(project, 'app/etc'), {recursive: true});
    fs.writeFileSync(path.join(project, '.ddev/config.yaml'), 'name: shop\n');
    fs.writeFileSync(projectOverride, overrideContents);
    fs.writeFileSync(path.join(project, 'app/etc/env.php'), '<?php return [];\n');
    const stub = (name, body) => fs.writeFileSync(path.join(dir, name), '#!/bin/bash\nset -eu\n' + body, {mode: 0o755});
    stub('docker', `
[[ $1 != info ]] || exit 0
case "$1 $2" in
    'compose version') echo 2.24.4 ;;
    'compose -f') cat "$WORKSPACE/rendered" ;;
    'version --format') echo linux/amd64 ;;
    'volume ls') [[ \${MUTAGEN:-} != volume ]] || echo shop_project_mutagen ;;
    'image tag')
        if [[ $4 == stock:shop ]]; then echo "$3" > "$WORKSPACE/stock-tag"
        elif [[ $4 == magelens-ddev-original:* ]]; then echo "$3" > "$WORKSPACE/pin"
        else exit 2; fi ;;
    'image ls') [[ ! -f "$WORKSPACE/pin" ]] || cat "$WORKSPACE/pin" ;;
    'image rm') [[ $3 == magelens-ddev-original:* ]] && rm "$WORKSPACE/pin" ;;
    'image inspect')
        case "$*" in
            *'{{.Id}}'*)
                if [[ $5 == stock:shop && -f "$WORKSPACE/stock-tag" ]]; then cat "$WORKSPACE/stock-tag"
                else [[ \${IMAGE_ERROR:-} != image ]] && echo "$5"; fi ;;
            *org.magelens.inputs*) echo fingerprint ;;
        esac ;;
    'inspect --format')
        if [[ $3 == '{{.Config.Image}}' ]]; then echo stock:shop
        else
            [[ \${IMAGE_ERROR:-} != container ]] || exit 1
            if [[ -s "$WORKSPACE/running-image" ]]; then cat "$WORKSPACE/running-image"; else echo "$ORIGINAL"; fi
        fi ;;
    'run --rm')
        if [[ $3 == -i ]]; then shift 6; exec "$NODE_BIN" "$@"; fi
        case "$*" in
            *'--write-selection'*)
                [[ "$*" == *' APPLICATION_DOMAIN=shop.ddev.site '* ]] || { echo 'Missing probe domain' >&2; exit 2; }
                if [[ \${EMPTY_PROBE:-} == 1 ]]; then exit 3; fi
                echo '{}' > "$WORKSPACE/.runtime/ddev-session/probe/browser-spec-selection.json" ;;
            *'bin/image-inputs.cjs inputs'*) echo fingerprint ;;
            *'MAGELENS_IMAGE_PLATFORM'*) echo "ghcr.io/magelens/runner-\${@: -1}@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" ;;
            *'docker/ddev/overlay.cjs '*" ghcr.io/magelens/runner-"*@*) echo "docker \${*: -3}" >> "$TRACE"; echo '{}' ;;
            *) exit 2 ;;
        esac ;;
    'ps -aq') ;;
    *) exit 2 ;;
esac
`);
    stub('php', `
case "\${1:-}" in
    '') cat >/dev/null; echo 'https://shop.ddev.site/' ;;
    /opt/php-coverage/verify.php) test "$2" = /opt/report/vendor/autoload.php ;;
    /opt/application/collection.php) test "$2" = stop && rm "$WORKSPACE/coverage/.active-run" ;;
    */project-hooks.php)
        [[ $2 == cleanup && $3 == /pcov-state/* ]] || exit 2
        for file in index.php fixture-hooks.php data.php; do
            test -r "$WORKSPACE/.runtime/pcov/\${3##*/}/$file" || exit 2
        done
        [[ \${FAIL_CLEANUP:-} != 1 ]] ;;
    *) exit 2 ;;
esac
`);
    stub('curl', 'printf "%s\\n" "$STOREFRONT_STATUS"\n');
    stub('ddev', `
echo "$*" >> "$TRACE"
if [[ $1 == debug ]]; then
    # This command can start the Mutagen daemon, which would keep the workspace lock after the launcher exits.
    if [[ /dev/fd/9 -ef "$WORKSPACE/.runtime" ]]; then echo 'mutagen inherited the launcher lock' >&2; exit 1; fi
    [[ \${MUTAGEN:-} != session ]] || echo 'URL: docker://ddev-shop-web/var/www/html'
elif [[ $1 == exec && $3 == web ]]; then
    export DDEV_PROJECT=shop DDEV_PHP_VERSION=8.4 DDEV_PRIMARY_URL=https://shop.ddev.site
    export DDEV_MUTAGEN_ENABLED=false
    [[ \${MUTAGEN:-} != enabled ]] || DDEV_MUTAGEN_ENABLED=true
    exec bash -c "$4"
elif [[ $1 == exec && $3 == runner ]]; then
    if [[ "$4" == *bin/project.cjs* ]]; then
        if [[ /dev/fd/9 -ef "$WORKSPACE/.runtime" ]]; then echo 'coverage inherited the launcher lock' >&2; exit 1; fi
        if [[ \${PAUSE_COVERAGE:-} == 1 ]]; then
            touch "$WORKSPACE/coverage-entered"
            read -r _ < "$WORKSPACE/coverage-resume"
        fi
        echo 'entered coverage discovery' >&2
        exit 1
    fi
elif [[ $1 == utility && $2 == compose-config ]]; then
    if [[ -L .ddev/docker-compose.override.yaml ]]; then
        grep -Fxq '    build: !reset null' .ddev/docker-compose.override.yaml
        grep -Fxq "    image: 'stock:shop'" .ddev/docker-compose.override.yaml
        grep -Fxq '    pull_policy: never' .ddev/docker-compose.override.yaml
        originals=(.ddev/*.magelens-original.yaml)
        [[ \${#originals[@]} == 1 ]]
        grep -Fq 'MAGELENS_TEST_OVERRIDE: preserve' "\${originals[0]}"
        if [[ \${BAD_RENDER:-} == 1 ]]; then
            echo '{"services":{"web":{"image":"stock:shop","pull_policy":"never","build":{"args":{"MAGELENS_TEST_OVERRIDE":"preserve"}}}}}' > "$WORKSPACE/rendered"
        else
            echo '{"services":{"web":{"image":"stock:shop","pull_policy":"never"}}}' > "$WORKSPACE/rendered"
        fi
    else
        grep -Fq 'MAGELENS_TEST_OVERRIDE: preserve' .ddev/docker-compose.override.yaml
    fi
elif [[ $1 == restart || $1 == start ]]; then
    if [[ $1 == restart ]]; then
        [[ -s "$WORKSPACE/pin" ]] || { echo 'Original web image was not pinned before restart' >&2; exit 1; }
        echo rebuilt > "$WORKSPACE/stock-tag"
    fi
    if [[ -f .ddev/web-build/Dockerfile.magelens ]]; then
        echo 'start instrumented web' >> "$TRACE"
        if [[ \${KILL_BUILD:-} == 1 ]]; then
            read -r launcher _ < "$WORKSPACE/.runtime/ddev-session/pid"
            kill -KILL "$launcher"
            exit 1
        fi
        [[ \${BROKEN_BUILD:-} != 1 ]]
    else
        echo 'start stock web' >> "$TRACE"
        if [[ $1 == start ]]; then
            [[ -L .ddev/docker-compose.override.yaml ]]
            [[ "$(cat "$WORKSPACE/pin")" == "$ORIGINAL" && "$(cat "$WORKSPACE/stock-tag")" == "$ORIGINAL" ]]
            echo "\${RESTORED_IMAGE:-$ORIGINAL}" > "$WORKSPACE/running-image"
        fi
    fi
elif [[ $1 == stop && -n \${PAUSE_STOP:-} ]]; then
    touch "$PAUSE_STOP/entered"
    read -r _ < "$PAUSE_STOP/resume"
elif [[ $1 != stop ]]; then exit 2
fi
`);
    // Advance the clock only in scripts sourced by the fixture's bash processes.
    fs.writeFileSync(path.join(dir, 'bash-env'), 'sleep() { SECONDS=$((SECONDS + 10)); }\n');
    const env = {...process.env, PATH: dir + ':' + process.env.PATH, TRACE: trace, WORKSPACE: workspace,
        ORIGINAL: original, STOREFRONT_STATUS: '200', BASH_ENV: path.join(dir, 'bash-env'), NODE_BIN: process.execPath};
    const run = (args = [], overrides = {}) => {
        fs.writeFileSync(trace, '');
        return spawnSync(path.join(workspace, 'bin/ddev-coverage'), [project, ...args],
            {env: {...env, ...overrides}, encoding: 'utf8', timeout: 10000});
    };
    return {workspace, project, runtime, session, workflow, lease, overlay, projectOverride, overrideContents, original, env, run,
        calls: () => fs.readFileSync(trace, 'utf8')};
}

test('DDEV empty probes leave the original application, services and publication in place', t => {
    const {workspace, run, calls, overlay, workflow} = launcherFixture(t);
    const report = path.join(workspace, 'coverage/index.html');
    fs.mkdirSync(path.dirname(report), {recursive: true});
    fs.writeFileSync(report, 'previous');
    for (const options of [[], ['--cypress', '--include-machine-report']]) {
        const result = run(options, {EMPTY_PROBE: '1'});
        assert.equal(result.status, 3, result.stderr);
        assert.doesNotMatch(calls(), /restart|stop|start|overlay.cjs|prepare.cjs/);
        assert.ok(!fs.existsSync(overlay) && !fs.existsSync(workflow));
        assert.equal(fs.readFileSync(report, 'utf8'), 'previous');
    }
});

test('DDEV runs the Cypress suite with --cypress and Playwright without it', t => {
    const {workspace, run, calls} = launcherFixture(t);
    for (const [args, browser] of [[[], 'playwright'], [['--cypress'], 'cypress'],
        [['--include-machine-report', '--cypress'], 'cypress'], [['--cypress', '--include-machine-report'], 'cypress']]) {
        const result = run(args);
        assert.equal(result.status, 1, result.stderr);
        assert.match(result.stderr, /entered coverage discovery/, args.join(' '));
        // The overlay receives the runner image and runner for both stages; discovery runs the same runner.
        assert.match(calls(), new RegExp(`^docker 8\\.4 runner ${browser}$`, 'm'));
        assert.match(calls(), new RegExp(`^docker 8\\.4 prepared ${browser}$`, 'm'));
        assert.match(calls(), new RegExp(`bin/project\\.cjs' '${browser}'`));
        for (const directory of ['cypress/screenshots', 'cypress/downloads']) {
            assert.ok(fs.statSync(path.join(workspace, directory)).isDirectory(), args.join(' '));
        }
        fs.rmSync(path.join(workspace, 'cypress'), {recursive: true, force: true});
    }
});

test('run-coverage rejects an unknown adapter browser runner before discovery', () => {
    const result = spawnSync(path.resolve(__dirname, '../compose/bin/run-coverage'), [], {encoding: 'utf8',
        env: {...process.env, MAGELENS_STORE_ADAPTER: 'ddev', MAGELENS_STORE_RUNNER: 'webdriver', MAGELENS_DDEV_PROJECT: '/nonexistent'}});
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /Unknown browser runner: webdriver/);
});

for (const directory of ['coverage', '.nyc_output', 'cypress', 'cypress/screenshots', 'cypress/downloads']) {
    test(`DDEV refuses a symlinked ${directory} directory before changing the project`, t => {
        const {workspace, project, session, lease, overlay, run, calls} = launcherFixture(t);
        const target = path.join(workspace, directory);
        fs.mkdirSync(path.dirname(target), {recursive: true});
        fs.symlinkSync(project, target);
        const before = fs.readdirSync(project);
        const result = run(['--cypress']);
        assert.equal(result.status, 1, result.stderr);
        assert.match(result.stderr, new RegExp(`directory ${directory} must not be a symlink`));
        assert.doesNotMatch(calls(), /^(start|restart)\b/m);
        assert.deepEqual(fs.readdirSync(project), before);
        for (const entry of [session, lease, overlay]) assert.equal(fs.existsSync(entry), false, entry);
    });
}

test('DDEV rejects invalid record storage before attachment but still allows recovery', t => {
    const {session, workflow, lease, overlay, run, calls} = launcherFixture(t);
    const invalid = {MAGELENS_RECORDS: 'zip'};
    const result = run([], invalid);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /MAGELENS_RECORDS must be raw or compressed/);
    assert.equal(calls(), '');
    for (const entry of [session, lease, overlay, workflow]) assert.equal(fs.existsSync(entry), false, entry);
    fs.mkdirSync(session);
    const restore = run(['--restore'], invalid);
    assert.equal(restore.status, 0, restore.stderr);
    assert.equal(fs.existsSync(session), false);
});

test('DDEV refuses a busy workspace and Mutagen stores before changing the project', t => {
    const {session, workflow, lease, overlay, run, calls} = launcherFixture(t);
    fs.mkdirSync(workflow);
    const busy = run();
    assert.equal(busy.status, 1, busy.stderr);
    assert.match(busy.stderr, /owns this workspace/);
    assert.deepEqual(fs.readdirSync(workflow), []);
    assert.equal(calls(), '');
    fs.rmdirSync(workflow);
    for (const mutagen of ['enabled', 'session', 'volume']) {
        const result = run([], {MUTAGEN: mutagen});
        assert.equal(result.status, 1, result.stderr);
        assert.match(result.stderr, /Mutagen/);
        assert.doesNotMatch(calls(), /^(start|restart|stop|mutagen)\b/m);
        for (const entry of [session, lease, overlay, workflow]) assert.equal(fs.existsSync(entry), false, entry);
    }
});

test('DDEV holds the workspace through the coverage child and restores after discovery fails', t => {
    const {workflow, session, lease, overlay, run} = launcherFixture(t);
    const result = run();
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /entered coverage discovery/);
    assert.doesNotMatch(result.stderr, /Restore incomplete/);
    for (const entry of [session, lease, overlay, workflow]) assert.equal(fs.existsSync(entry), false, entry);
});

test('DDEV restores a killed web build without restarting it and retains reservations until verified', t => {
    const {session, workflow, lease, overlay, original, run, calls} = launcherFixture(t);
    const killed = run([], {KILL_BUILD: '1'});
    assert.equal(killed.signal, 'SIGKILL', killed.stderr);
    assert.equal(fs.readFileSync(path.join(session, 'web.image'), 'utf8').trim(), original);
    assert.ok(fs.existsSync(overlay));

    // A replacement workspace lock must survive a recovery attempt.
    const owned = fs.readlinkSync(workflow);
    fs.unlinkSync(workflow);
    fs.mkdirSync(workflow);
    const foreign = run(['--restore']);
    assert.equal(foreign.status, 1, foreign.stderr);
    assert.match(foreign.stderr, /does not own the workspace lock/);
    assert.deepEqual(fs.readdirSync(workflow), []);
    fs.rmdirSync(workflow);
    fs.symlinkSync(owned, workflow);

    for (const [failure, reason] of [
        [{IMAGE_ERROR: 'container'}, /Could not inspect/],
        [{IMAGE_ERROR: 'image'}, /Could not inspect/],
        [{RESTORED_IMAGE: 'sha256:' + 'b'.repeat(64)}, /original web image/],
        [{STOREFRONT_STATUS: '404'}, /HTTP 404/]
    ]) {
        const result = run(['--restore'], {BROKEN_BUILD: '1', ...failure});
        assert.equal(result.status, 1, result.stderr);
        assert.match(result.stderr, reason);
        assert.doesNotMatch(calls(), /start instrumented web/);
        assert.equal(fs.existsSync(overlay), false);
        for (const entry of [session, workflow, lease]) assert.ok(fs.existsSync(entry), entry);
    }
    const result = run(['--restore'], {BROKEN_BUILD: '1'});
    assert.equal(result.status, 0, result.stderr);
    for (const entry of [session, workflow, lease]) assert.equal(fs.existsSync(entry), false, entry);
});

test('DDEV checks the final web build before stopping and restores the user override', t => {
    const {session, overlay, projectOverride, overrideContents, run, calls} = launcherFixture(t);
    assert.equal(run([], {KILL_BUILD: '1'}).signal, 'SIGKILL');
    const refused = run(['--restore'], {BAD_RENDER: '1'});
    assert.equal(refused.status, 1, refused.stderr);
    assert.match(refused.stderr, /original web image with its build disabled/);
    assert.doesNotMatch(calls(), /^stop\b|start stock web/m);
    assert.ok(fs.existsSync(overlay));
    assert.ok(fs.existsSync(session));
    assert.equal(fs.readFileSync(projectOverride, 'utf8'), overrideContents);
    assert.equal(fs.lstatSync(projectOverride).isSymbolicLink(), false);
    const restored = run(['--restore']);
    assert.equal(restored.status, 0, restored.stderr);
    assert.match(calls(), /utility compose-config[\s\S]*stop[\s\S]*utility compose-config[\s\S]*start stock web/);
    assert.equal(fs.readFileSync(projectOverride, 'utf8'), overrideContents);
    assert.equal(fs.lstatSync(projectOverride).isSymbolicLink(), false);
    assert.equal(fs.existsSync(session), false);
});

test('DDEV recovers the user override after an interrupted restore', t => {
    const {session, projectOverride, overrideContents, run} = launcherFixture(t);
    assert.equal(run([], {KILL_BUILD: '1'}).signal, 'SIGKILL');
    const backup = path.join(path.dirname(projectOverride), 'docker-compose.override.z.magelens-original.yaml');
    const pin = path.join(session, 'pinned-web.yaml');
    fs.writeFileSync(pin, '');
    fs.writeFileSync(path.join(session, 'restore-paths'), projectOverride + '\0' + backup + '\0');
    fs.renameSync(projectOverride, backup);
    fs.symlinkSync(pin, projectOverride);
    const restored = run(['--restore']);
    assert.equal(restored.status, 0, restored.stderr);
    assert.equal(fs.readFileSync(projectOverride, 'utf8'), overrideContents);
    assert.equal(fs.lstatSync(projectOverride).isSymbolicLink(), false);
    assert.equal(fs.existsSync(backup), false);
});

test('DDEV refuses recovery after only the launcher dies in a checkout with brackets', async t => {
    const {workspace, project, session, lease, overlay, env, run, calls} = launcherFixture(t);
    const fifo = path.join(workspace, 'coverage-resume');
    assert.equal(spawnSync('mkfifo', [fifo]).status, 0);
    const launcher = spawn(path.join(workspace, 'bin/ddev-coverage'), [project],
        {env: {...env, PAUSE_COVERAGE: '1'}, stdio: 'ignore'});
    const finished = once(launcher, 'exit');
    try {
        const deadline = Date.now() + 10000;
        while (!fs.existsSync(path.join(workspace, 'coverage-entered'))) {
            assert.ok(launcher.exitCode === null && Date.now() < deadline, 'coverage did not reach discovery');
            await delay(20);
        }
        launcher.kill('SIGKILL');
        assert.deepEqual(await finished, [null, 'SIGKILL']);
        const active = run(['--restore']);
        assert.equal(active.status, 1, active.stderr);
        assert.match(active.stderr, /Coverage is still running/);
        assert.doesNotMatch(calls(), /^stop\b/m);
        for (const entry of [session, lease, overlay]) assert.ok(fs.existsSync(entry), entry);
    } finally {
        if (fs.existsSync(path.join(workspace, 'coverage-entered'))) fs.writeFileSync(fifo, 'resume\n');
        else launcher.kill();
    }
    const deadline = Date.now() + 10000;
    for (;;) {
        const recovered = run(['--restore']);
        if (recovered.status === 0) break;
        assert.match(recovered.stderr, /Coverage is still running/);
        assert.ok(Date.now() < deadline, recovered.stderr);
        await delay(20);
    }
    assert.equal(fs.existsSync(session), false);
});

test('DDEV keeps the session when process lookup fails and restores after ps confirms the PID is gone', t => {
    const {session, workflow, lease, overlay, env, run, calls} = launcherFixture(t);
    assert.equal(run([], {KILL_BUILD: '1'}).signal, 'SIGKILL');
    const portableStartup = fs.readFileSync(env.BASH_ENV, 'utf8') + 'OSTYPE=darwin\n';
    fs.writeFileSync(env.BASH_ENV, portableStartup + 'ps() { return 1; }\n');

    const failed = run(['--restore']);
    assert.equal(failed.status, 1, failed.stderr);
    assert.match(failed.stderr, /Could not determine whether.*running.*session was retained/i);
    assert.equal(calls(), '');
    for (const entry of [session, workflow, lease, overlay]) assert.ok(fs.existsSync(entry), entry);

    fs.writeFileSync(env.BASH_ENV, portableStartup);
    const restored = run(['--restore']);
    assert.equal(restored.status, 0, restored.stderr);
    for (const entry of [session, workflow, lease, overlay]) assert.equal(fs.existsSync(entry), false, entry);
});

test('DDEV serializes competing restores and attaches until teardown releases the session', async t => {
    const {workspace, project, session, workflow, lease, overlay, env, run} = launcherFixture(t);
    assert.equal(run([], {KILL_BUILD: '1'}).signal, 'SIGKILL');
    const fifo = path.join(workspace, 'resume');
    assert.equal(spawnSync('mkfifo', [fifo]).status, 0);
    const first = spawn(path.join(workspace, 'bin/ddev-coverage'), [project, '--restore'],
        {env: {...env, PAUSE_STOP: workspace}, stdio: 'ignore'});
    const finished = once(first, 'exit');
    try {
        const deadline = Date.now() + 10000;
        while (!fs.existsSync(path.join(workspace, 'entered'))) {
            assert.ok(first.exitCode === null && Date.now() < deadline, 'first restore did not reach ddev stop');
            await delay(20);
        }
        for (const args of [['--restore'], []]) {
            const busy = run(args);
            assert.equal(busy.status, 1, busy.stderr);
            assert.match(busy.stderr, /using or restoring/);
            for (const entry of [session, workflow, lease, overlay]) assert.ok(fs.existsSync(entry), entry);
        }
    } finally {
        if (fs.existsSync(path.join(workspace, 'entered'))) fs.writeFileSync(fifo, 'resume\n');
        else first.kill();
    }
    assert.equal((await finished)[0], 0);
    assert.equal(fs.existsSync(path.join(workspace, 'pin')), false);
    assert.equal(run([], {KILL_BUILD: '1'}).signal, 'SIGKILL');
    for (const entry of [session, workflow, lease, overlay]) assert.ok(fs.existsSync(entry), entry);
    assert.equal(run(['--restore']).status, 0);
});

test('DDEV reclaims interrupted reservations before changes and leaves foreign locks alone', t => {
    const {project, session, workflow, lease, run, calls} = launcherFixture(t);
    fs.mkdirSync(lease);
    fs.mkdirSync(workflow);
    for (const hasProject of [false, true]) {
        fs.mkdirSync(session);
        if (hasProject) fs.writeFileSync(path.join(session, 'project'), project + '\n');
        const result = run(['--restore']);
        assert.equal(result.status, 0, result.stderr);
        assert.equal(fs.existsSync(session), false);
        assert.deepEqual(fs.readdirSync(workflow), []);
        assert.deepEqual(fs.readdirSync(lease), []);
        assert.equal(calls(), '');
    }
    fs.mkdirSync(session);
    fs.writeFileSync(path.join(session, 'project'), project + '\n');
    fs.writeFileSync(path.join(session, 'application'), '');
    const ambiguous = run(['--restore']);
    assert.equal(ambiguous.status, 1, ambiguous.stderr);
    assert.ok(fs.existsSync(path.join(session, 'application')));
    fs.rmSync(session, {recursive: true});
    fs.rmdirSync(lease);
    fs.rmdirSync(workflow);
    fs.mkdirSync(session);
    fs.writeFileSync(path.join(session, 'project'), project + '\n');
    fs.mkdirSync(path.join(session, 'workflow.lock'));
    fs.symlinkSync(path.join(session, 'workflow.lock'), workflow);
    assert.equal(run(['--restore']).status, 0);
    assert.equal(fs.lstatSync(workflow, {throwIfNoEntry: false}), undefined);
    assert.match(run().stderr, /entered coverage discovery/);
});

test('DDEV restores the instrumented services for pending collection and fixture cleanup', t => {
    const {workspace, runtime, session, run, calls} = launcherFixture(t);
    assert.equal(run([], {KILL_BUILD: '1'}).signal, 'SIGKILL');
    fs.writeFileSync(path.join(session, 'application'), '');
    fs.writeFileSync(path.join(workspace, 'coverage/.active-run'), 'interrupted\n');
    fs.writeFileSync(path.join(runtime, 'hooks-active'), '');
    const state = path.join(runtime, 'pcov');
    fs.mkdirSync(state, {recursive: true});
    const result = run(['--restore']);
    assert.deepEqual(fs.readdirSync(state), []);
    assert.equal(result.status, 0, result.stderr);
    assert.match(calls(), /start instrumented web[\s\S]*runner-suite[\s\S]*collection\.php[\s\S]*project-hooks\.php[\s\S]*start stock web/);
    assert.equal(fs.existsSync(path.join(workspace, 'coverage/.active-run')), false);
    assert.equal(fs.existsSync(path.join(runtime, 'hooks-active')), false);
});

test('DDEV retains pending fixture cleanup and removes staged Core on failure', t => {
    const {workspace, runtime, session, run} = launcherFixture(t);
    assert.equal(run([], {KILL_BUILD: '1'}).signal, 'SIGKILL');
    fs.writeFileSync(path.join(session, 'application'), '');
    fs.writeFileSync(path.join(runtime, 'hooks-active'), '');
    const state = path.join(runtime, 'pcov');
    fs.mkdirSync(state, {recursive: true});
    assert.equal(run(['--restore'], {FAIL_CLEANUP: '1'}).status, 1);
    assert.equal(fs.existsSync(path.join(runtime, 'hooks-active')), true);
    assert.deepEqual(fs.readdirSync(state), []);
    const restored = run(['--restore']);
    assert.equal(restored.status, 0, restored.stderr);
    assert.equal(fs.existsSync(path.join(runtime, 'hooks-active')), false);
});
