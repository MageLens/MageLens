// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {overlay} = require('../compose/docker/ddev/overlay.cjs');

test('DDEV uses the exact adapter from the pinned Core package', () => {
    const core = require.resolve('@magelens/core/environmentAdapter/v1/ddev.sh');
    assert.deepEqual(fs.readFileSync(core), fs.readFileSync(path.resolve(__dirname, '../compose/docker/ddev/adapter.sh')));
});

test('DDEV web serves disposable source and static files and loads the coverage scope for FPM and CLI', () => {
    const workspace = '/work/magelens';
    const source = '/shop';
    const {services} = overlay({workspace, source, runner: 'runner:1', url: 'https://shop.ddev.site:30001/',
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
    const {services: {runner}} = overlay({workspace: '/work/magelens', source: '/shop', runner: 'runner:1',
        url: 'https://shop.ddev.site:30001/', uid: 501, gid: 20, name: 'shop', phpVersion: '8.4'}, []);
    assert.equal(runner.container_name, 'ddev-shop-runner');
    assert.deepEqual(runner.labels, {'com.ddev.site-name': 'shop', 'com.ddev.approot': '/shop', 'org.magelens.workspace': '/work/magelens'});
    assert.equal(runner.extra_hosts, undefined);
    assert.equal(runner.image, 'runner:1');
    assert.equal(runner.environment.PLAYWRIGHT_BASE_URL, 'https://shop.ddev.site:30001/');
    assert.equal(runner.volumes.find(v => v.target === '/workspace/src').read_only, true);
});

test('ddev-coverage rejects a relative project path and unknown options before touching the project', () => {
    const command = path.resolve(__dirname, '../compose/bin/ddev-coverage');
    for (const args of [[], ['shop'], ['/shop', '--start'], ['/shop', '--restore', 'extra']]) {
        const result = spawnSync(command, args, {encoding: 'utf8', env: {...process.env, PATH: '/usr/bin:/bin'}});
        assert.equal(result.status, 1, args.join(' '));
        assert.match(result.stderr, /Usage: bin\/ddev-coverage/);
    }
});

function launcherFixture(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ddev-coverage-'));
    t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
    const workspace = path.join(dir, 'workspace');
    const project = path.join(dir, 'shop');
    const runtime = path.join(workspace, '.runtime');
    const session = path.join(runtime, 'ddev-session');
    const workflow = path.join(runtime, 'workflow.lock');
    const lease = path.join(project, '.magelens-coverage.lock');
    const overlay = path.join(project, '.ddev/docker-compose.magelens.yaml');
    const trace = path.join(dir, 'trace');
    const original = 'sha256:' + 'a'.repeat(64);
    for (const file of ['dependencies.yaml', 'bin/common', 'bin/dependencies', 'bin/coverage-cleanup',
        'bin/ddev-coverage', 'bin/run-coverage', 'docker/warden/runner-image', 'docker/ddev/adapter.sh',
        'docker/ddev/Dockerfile', 'docker/php/storefront-ready.sh', 'docker/php/store-preflight.php',
        ...['composer.json', 'composer.lock', 'coverage.ini', 'collect.php', 'php-layout-compatibility.php',
            'collection.php'].map(file => 'docker/php/' + file)]) {
        const target = path.join(workspace, file);
        fs.mkdirSync(path.dirname(target), {recursive: true});
        fs.copyFileSync(path.resolve(__dirname, '../compose', file), target);
    }
    fs.mkdirSync(runtime);
    fs.mkdirSync(path.join(project, '.ddev/web-build'), {recursive: true});
    fs.mkdirSync(path.join(project, 'app/etc'), {recursive: true});
    fs.writeFileSync(path.join(project, '.ddev/config.yaml'), 'name: shop\n');
    fs.writeFileSync(path.join(project, 'app/etc/env.php'), '<?php return [];\n');
    const stub = (name, body) => fs.writeFileSync(path.join(dir, name), '#!/bin/bash\nset -eu\n' + body, {mode: 0o755});
    stub('docker', `
[[ $1 != info ]] || exit 0
case "$1 $2" in
    'compose version') echo 2.24.4 ;;
    'volume ls') [[ \${MUTAGEN:-} != volume ]] || echo shop_project_mutagen ;;
    'image inspect')
        case "$*" in
            *'{{.Id}}'*) [[ \${IMAGE_ERROR:-} != image ]] && echo "$RESTORED_IMAGE" ;;
            *org.magelens.inputs*) echo fingerprint ;;
        esac ;;
    'inspect --format') [[ \${IMAGE_ERROR:-} != container ]] && echo "$RESTORED_IMAGE" ;;
    'run --rm')
        if [[ "$*" == *bin/image-inputs.cjs* ]]; then echo fingerprint; else echo '{}'; fi ;;
    'ps -aq') ;;
    *) exit 2 ;;
esac
`);
    stub('php', `
case "\${1:-}" in
    '') cat >/dev/null; echo 'https://shop.ddev.site/' ;;
    -r) echo "$PCOV_VERSION" ;;
    */collection.php) rm "$WORKSPACE/coverage/.active-run" ;;
    */project-hooks.php) ;;
    *) exit 2 ;;
esac
`);
    stub('curl', 'printf "%s\\n" "$STOREFRONT_STATUS"\n');
    stub('ddev', `
echo "$*" >> "$TRACE"
if [[ $1 == debug ]]; then
    [[ \${MUTAGEN:-} != session ]] || echo 'URL: docker://ddev-shop-web/var/www/html'
elif [[ $1 == exec && $3 == web ]]; then
    export DDEV_PROJECT=shop DDEV_PHP_VERSION=8.4 DDEV_PRIMARY_URL=https://shop.ddev.site
    export DDEV_MUTAGEN_ENABLED=false
    [[ \${MUTAGEN:-} != enabled ]] || DDEV_MUTAGEN_ENABLED=true
    exec bash -c "$4"
elif [[ $1 == exec && $3 == runner ]]; then
    if [[ "$4" == *bin/project.cjs* ]]; then
        echo 'entered coverage discovery' >&2
        exit 1
    fi
elif [[ $1 == restart || $1 == start ]]; then
    if [[ -f .ddev/web-build/Dockerfile.magelens ]]; then
        echo 'start instrumented web' >> "$TRACE"
        if [[ \${KILL_BUILD:-} == 1 ]]; then
            kill -KILL "$(cat "$WORKSPACE/.runtime/ddev-session/pid")"
            exit 1
        fi
        [[ \${BROKEN_BUILD:-} != 1 ]]
    else
        echo 'start stock web' >> "$TRACE"
    fi
elif [[ $1 != stop ]]; then exit 2
fi
`);
    // Advance the clock only in scripts sourced by the fixture's bash processes.
    fs.writeFileSync(path.join(dir, 'bash-env'), 'sleep() { SECONDS=$((SECONDS + 10)); }\n');
    const env = {...process.env, PATH: dir + ':' + process.env.PATH, TRACE: trace, WORKSPACE: workspace,
        RESTORED_IMAGE: original, STOREFRONT_STATUS: '200', BASH_ENV: path.join(dir, 'bash-env')};
    const run = (args = [], overrides = {}) => {
        fs.writeFileSync(trace, '');
        return spawnSync(path.join(workspace, 'bin/ddev-coverage'), [project, ...args],
            {env: {...env, ...overrides}, encoding: 'utf8', timeout: 10000});
    };
    return {workspace, runtime, session, workflow, lease, overlay, original, run, calls: () => fs.readFileSync(trace, 'utf8')};
}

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

test('DDEV restores the instrumented services for pending collection and fixture cleanup', t => {
    const {workspace, runtime, session, run, calls} = launcherFixture(t);
    assert.equal(run([], {KILL_BUILD: '1'}).signal, 'SIGKILL');
    fs.writeFileSync(path.join(session, 'application'), '');
    fs.writeFileSync(path.join(workspace, 'coverage/.active-run'), 'interrupted\n');
    fs.writeFileSync(path.join(runtime, 'hooks-active'), '');
    const result = run(['--restore']);
    assert.equal(result.status, 0, result.stderr);
    assert.match(calls(), /start instrumented web[\s\S]*runner-suite[\s\S]*collection\.php[\s\S]*project-hooks\.php[\s\S]*start stock web/);
    assert.equal(fs.existsSync(path.join(workspace, 'coverage/.active-run')), false);
    assert.equal(fs.existsSync(path.join(runtime, 'hooks-active')), false);
});
