// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {overlay} = require('../compose/docker/warden/overlay.cjs');
const shim = path.resolve(__dirname, '../compose/docker/warden/magelens-warden-compose');

test('Warden installs only missing build tools and propagates package failures', () => {
    const recipe = fs.readFileSync(path.resolve(__dirname, '../compose/docker/warden/Dockerfile'), 'utf8');
    const step = recipe.replace(/\\\n/g, ' ').split('\n').find(line => line.startsWith('RUN ') && line.includes('dnf install'));
    const run = (missing, status = 0) => spawnSync('sh', ['-c', [
        'rpm() { case " $missing " in *" $3 "*) return 1;; esac; }',
        'dnf() { echo "$*"; if [ "$1" = install ]; then return "$status"; fi; }',
        step.slice(4)
    ].join('\n')], {encoding: 'utf8', env: {missing, status: String(status)}});
    for (const missing of ['', 'diffutils', 'gcc make autoconf diffutils patch tar gzip']) {
        const result = run(missing);
        assert.equal(result.status, 0, result.stderr);
        assert.equal(result.stdout, missing ? 'install -y ' + missing + '\nclean all\n' : '');
    }
    assert.equal(run('gcc patch', 7).status, 7);
});

test('PHP and nginx share disposable source and static files, and the runner reads the original source', () => {
    const workspace = '/work/magelens';
    const source = '/shop/web';
    const nginx = 'sha256:' + 'a'.repeat(64);
    const {services} = overlay({workspace, source, runner: 'runner', php: 'php', nginx, url: 'https://app.shop.test',
        address: '172.20.0.5', uid: 1000, gid: 1000, browser: 'playwright', inputs: ['assets', 'custom tests']}, ['app/code/Example/Module']);
    assert.equal(services.nginx.image, nginx);
    assert.equal(services.nginx.pull_policy, 'never');
    for (const service of [services.nginx, services['php-fpm']]) {
        const byTarget = Object.fromEntries(service.volumes.map(v => [v.target, v]));
        assert.equal(byTarget['/var/www/html/app/code/Example/Module'].source, workspace + '/.runtime/app/code/Example/Module');
        assert.equal(byTarget['/var/www/html/app/code/Example/Module'].read_only, true);
        assert.equal(byTarget['/var/www/html/pub/static'].source, workspace + '/.runtime/warden-session/assets/pub/static');
    }
    assert.equal(services.runner.volumes.find(v => v.target === '/workspace/src').read_only, true);
    assert.deepEqual(services.runner.volumes.find(v => v.target === '/workspace/assets'), {
        type: 'bind', source: workspace + '/assets', target: '/workspace/assets',
        read_only: true, bind: {create_host_path: false}
    });
    assert.deepEqual(services.runner.volumes.find(v => v.target === '/workspace/.nyc_output'), {
        type: 'bind', source: workspace + '/.nyc_output', target: '/workspace/.nyc_output',
        read_only: false, bind: {create_host_path: false}
    });
    assert.equal(services.runner.volumes.find(v => v.target === '/workspace/custom tests').read_only, true);
    assert.deepEqual(services.runner.extra_hosts, {'app.shop.test': '172.20.0.5'});
});

test('Warden scoped recreation uses its resolved Compose arguments and never creates dependencies', t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'warden-command-'));
    t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
    fs.writeFileSync(path.join(dir, 'docker'), '#!/bin/sh\nprintf "%s\\n" "$@" >> "$TRACE"\n', {mode: 0o755});
    const env = {...process.env, PATH: dir + ':' + process.env.PATH, TRACE: path.join(dir, 'trace'),
        MAGELENS_WARDEN_PROJECT: dir, MAGELENS_WARDEN_NAME: 'shop', MAGELENS_WARDEN_OVERLAY: '/tmp/overlay.json',
        MAGELENS_WARDEN_APPLY: 'application'};
    const prefix = ['--project-directory', dir, '-p', 'shop', '-f', 'stock.yml', '-f', 'custom.yml'];
    const run = (...args) => spawnSync(shim, [...prefix, ...args], {env, encoding: 'utf8'});
    assert.equal(run('config', '--services').status, 0);
    assert.deepEqual(fs.readFileSync(env.TRACE, 'utf8').trim().split('\n'), ['network', 'inspect', 'shop_default',
        'compose', ...prefix, '-f', '/tmp/overlay.json', 'up', '-d', '--no-deps', '--no-build', '--pull', 'never',
        '--wait', '--wait-timeout', '120', 'php-fpm', 'nginx']);
    assert.equal(run('up', '--no-start').status, 2);
    env.MAGELENS_WARDEN_OVERLAY = '';
    env.MAGELENS_WARDEN_APPLY = '';
    fs.writeFileSync(env.TRACE, '');
    assert.equal(run('ps', '-q', 'db').status, 0);
    assert.deepEqual(fs.readFileSync(env.TRACE, 'utf8').trim().split('\n'), ['compose', ...prefix, 'ps', '-q', 'db']);
});

function recoveryFixture(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'warden-recovery-'));
    t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
    const workspace = path.join(dir, 'workspace');
    const project = path.join(dir, 'shop');
    const runtime = path.join(workspace, '.runtime');
    const session = path.join(runtime, 'warden-session');
    const lease = path.join(project, '.magelens-coverage.lock');
    const command = path.join(workspace, 'bin/warden-coverage');
    const trace = path.join(dir, 'trace');
    fs.mkdirSync(session, {recursive: true});
    fs.mkdirSync(lease, {recursive: true});
    fs.mkdirSync(path.join(workspace, 'coverage'));
    fs.mkdirSync(path.join(runtime, 'pcov'));
    fs.writeFileSync(path.join(project, '.env'), 'WARDEN_ENV_NAME=shop\nWARDEN_ENV_TYPE=magento2\n');
    for (const file of ['dependencies.yaml', 'bin/common', 'bin/dependencies', 'bin/coverage-cleanup', 'bin/host-process', 'bin/adapter-arguments',
        'bin/warden-coverage', 'bin/run-coverage',
        'docker/warden/magelens-warden-compose', 'docker/warden/runner-image',
        'docker/php/storefront-ready.sh', 'docker/php/store-preflight.php']) {
        const target = path.join(workspace, file);
        fs.mkdirSync(path.dirname(target), {recursive: true});
        fs.copyFileSync(path.resolve(__dirname, '../compose', file), target);
    }
    // Keep the readiness deadline tests deterministic.
    const startup = path.join(dir, 'bash-env');
    fs.writeFileSync(startup, 'sleep() { SECONDS=$((SECONDS + 10)); }\n');
    fs.writeFileSync(path.join(dir, 'warden'), `#!/bin/bash
[[ $1 == env ]] || exit 2
shift
if [[ -n "$DOCKER_COMPOSE_COMMAND" ]]; then
    exec "$DOCKER_COMPOSE_COMMAND" --project-directory "$MAGELENS_WARDEN_PROJECT" -p shop -f stock.yml "$@"
fi
exec docker compose --project-directory "$MAGELENS_WARDEN_PROJECT" -p shop -f stock.yml "$@"
`, {mode: 0o755});
    fs.writeFileSync(path.join(dir, 'curl'), `#!${process.execPath}
const fs = require('node:fs');
const trace = process.env.TRACE;
fs.appendFileSync(trace, JSON.stringify(['curl', ...process.argv.slice(2)]) + '\\n');
const probes = fs.readFileSync(trace, 'utf8').trim().split('\\n').map(JSON.parse).filter(call => call[0] === 'curl').length;
const responses = JSON.parse(process.env.HTTP_RESPONSES);
console.log([responses[Math.min(probes, responses.length) - 1]].flat().join('\\t'));
`, {mode: 0o755});
    fs.writeFileSync(path.join(dir, 'docker'), `#!${process.execPath}
const fs = require('node:fs');
const {spawnSync} = require('node:child_process');
const args = process.argv.slice(2);
const [command, subcommand] = args;
const trace = process.env.TRACE;
fs.appendFileSync(trace, JSON.stringify(args) + '\\n');
const calls = () => fs.readFileSync(trace, 'utf8').trim().split('\\n').map(JSON.parse);
const databaseProbes = () => calls().filter(call => call.includes('timeout')).length;
const unavailable = Number(process.env.DB_UNAVAILABLE_PROBES);
const attach = process.env.WARDEN_TEST_ATTACH === '1';
const workspace = __dirname + '/workspace';
const project = process.env.MAGELENS_WARDEN_PROJECT;
const published = 'ghcr.io/magelens/runner-playwright@sha256:' + 'c'.repeat(64);
if (command === 'compose') {
    if (subcommand === 'version') { console.log('2.24.4'); process.exit(); }
    let offset = 5;
    while (args[offset] === '-f') offset += 2;
    const [action, ...options] = args.slice(offset);
    if (action === 'ps') {
        console.log(options.includes('--format') ? 'running healthy' : (options.at(-1) === 'php-fpm' ? '1' : '2').repeat(12));
    } else if (action === 'config' && attach) console.log('php-fpm\\nnginx');
    else if (action === 'exec') {
        if (options[1] === 'runner') {
            if (attach && options.includes('bin/prepare.cjs')) process.exit();
            if (attach && options.includes('bin/project.cjs')) {
                const session = workspace + '/.runtime/warden-session';
                for (const record of ['pid', 'coverage.pid']) {
                    const [, pid, start] = /^(\\d+) (.+)$/.exec(fs.readFileSync(session + '/' + record, 'utf8').trim());
                    const result = spawnSync('ps', ['-p', pid, '-o', 'lstart='], {encoding: 'utf8', env: {...process.env, LC_ALL: 'C'}});
                    if (result.status !== 0 || result.stdout.trim() !== start) process.exit(2);
                }
                console.error('entered Warden coverage discovery');
            }
            process.exit(1);
        }
        if (options[2] === 'bash' && options[3] === '-s') {
            const result = spawnSync('bash', options.slice(3), {input: fs.readFileSync(0), encoding: 'utf8'});
            process.stdout.write(result.stdout);
            process.stderr.write(result.stderr);
            process.exit(result.status ?? 1);
        } else if (options.length === 3 && options[2] === 'php') {
            if (fs.readFileSync(0, 'utf8') !== fs.readFileSync(__dirname + '/workspace/docker/php/store-preflight.php', 'utf8')) process.exit(2);
            console.log('https://app.shop.test/');
        } else if (attach && options[2] === 'id') {
            console.log(process.getuid());
        } else if (attach && options[2] === 'php' && options[3] === '-r') {
            console.log('app.shop.test');
        } else if (attach && options[2] === 'getent') {
            console.log('172.20.0.5 STREAM app.shop.test');
        } else if (options[2] === 'timeout') {
            if (databaseProbes() <= unavailable) process.exit(1);
        } else if (options.includes('/opt/application/collection.php') && options.at(-1) === 'stop') {
            fs.unlinkSync(__dirname + '/workspace/coverage/.active-run');
        } else if (options.includes('/application/docker/php/project-hooks.php')) {
            if (databaseProbes() <= unavailable) process.exit(1);
            if (options.at(-2) !== 'cleanup' || !options.at(-1).startsWith('/pcov-state/')) process.exit(2);
            const tools = options.at(-1).replace('/pcov-state/', __dirname + '/workspace/.runtime/pcov/');
            for (const file of ['index.php', 'fixture-hooks.php', 'data.php']) fs.accessSync(tools + '/' + file);
        } else process.exit(2);
    } else if (!['up', 'start'].includes(action)) process.exit(2);
} else if (command === 'inspect') {
    const format = args[2];
    if (format.includes('project.working_dir') || format.includes('/var/www/html')) console.log(project);
    else if (format.includes('com.docker.compose.project')) console.log('shop');
    else if (format.includes('.IPAddress')) console.log('172.20.0.5');
    else console.log('sha256:' + (args.at(-1) === '1'.repeat(12) ? 'a' : 'b').repeat(64));
} else if (command === 'version' && attach) console.log('linux/arm64');
else if (command === 'run' && attach) {
    if (args.includes('--write-selection')) {
        if (process.env.EMPTY_PROBE) process.exit(3);
        fs.writeFileSync(workspace + '/.runtime/warden-session/probe/browser-spec-selection.json', '{}');
    } else if (args.includes('inputs')) console.log('fingerprint');
    else if (args.includes('-e')) console.log(published);
    else if (args.includes('docker/warden/overlay.cjs') && args.includes(published)) console.log('{}');
    else process.exit(2);
} else if (command === 'image' && args[3]?.includes('org.magelens.inputs')) console.log('fingerprint');
else if (command === 'ps' && subcommand === '-aq' && !attach) console.log('3'.repeat(12));
else if (!['info', 'network', 'image', 'ps', 'rm', 'tag', 'build'].includes(command)) process.exit(2);
`, {mode: 0o755});
    const env = {...process.env, BASH_ENV: startup, PATH: dir + ':' + process.env.PATH, TRACE: trace};
    const run = (responses = ['200'], databaseUnavailableProbes = 0) => {
        fs.writeFileSync(trace, '');
        return spawnSync(command, [project, '--restore'], {env: {...env,
            HTTP_RESPONSES: JSON.stringify(responses), DB_UNAVAILABLE_PROBES: databaseUnavailableProbes}, encoding: 'utf8'});
    };
    const attached = () => {
        fs.writeFileSync(path.join(lease, 'workspace'), workspace + '\n');
        for (const [file, contents] of Object.entries({project, name: 'shop', url: 'https://app.shop.test/',
            'php-fpm.image': 'sha256:' + 'a'.repeat(64), 'nginx.image': 'sha256:' + 'b'.repeat(64),
            application: '', 'compose.json': '{}', dependencies: 'db\nopensearch'})) {
            fs.writeFileSync(path.join(session, file), contents + '\n');
        }
        fs.mkdirSync(path.join(session, 'workflow'));
        fs.symlinkSync(path.join(session, 'workflow'), path.join(runtime, 'workflow.lock'));
    };
    return {workspace, project, runtime, session, lease, command, env, run, attached, startup,
        calls: () => fs.readFileSync(trace, 'utf8').trim().split('\n').map(JSON.parse)};
}

test('Warden rejects invalid record storage before attachment but still allows recovery', t => {
    const {project, session, lease, command, env, run} = recoveryFixture(t);
    env.MAGELENS_RECORDS = 'zip';
    const restore = run();
    assert.equal(restore.status, 0, restore.stderr);
    assert.equal(fs.existsSync(session), false);
    assert.equal(fs.existsSync(lease), false);
    fs.writeFileSync(env.TRACE, '');
    const result = spawnSync(command, [project], {encoding: 'utf8', env});
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /MAGELENS_RECORDS must be raw or compressed/);
    assert.equal(fs.readFileSync(env.TRACE, 'utf8'), '');
    for (const entry of [session, lease]) assert.equal(fs.existsSync(entry), false, entry);
});

test('Warden empty probes mount custom paths read-only before touching services', t => {
    const {workspace, project, session, lease, command, env, calls} = recoveryFixture(t);
    fs.rmdirSync(session);
    fs.rmdirSync(lease);
    fs.mkdirSync(path.join(project, 'app/etc'), {recursive: true});
    fs.writeFileSync(path.join(project, 'app/etc/env.php'), '<?php return [];');
    fs.mkdirSync(path.join(workspace, 'custom [tests]'));
    for (const options of [[], ['--cypress']]) {
        const result = spawnSync(command, [project, ...options], {encoding: 'utf8',
            env: {...env, EMPTY_PROBE: '1', WARDEN_TEST_ATTACH: '1', HTTP_RESPONSES: '["200"]'}});
        assert.equal(result.status, 3, result.stderr);
        assert.ok(calls().some(call => call.includes('--write-selection') && call.includes('--read-only') &&
            call.includes('APPLICATION_DOMAIN=app.shop.test') &&
            call.includes(workspace + '/custom [tests]:/workspace/custom [tests]:ro')));
        assert.ok(!calls().some(call => ['up', 'start', 'stop', 'tag', 'build'].some(action => call.includes(action))));
        assert.ok(!fs.existsSync(session) && !fs.existsSync(lease));
    }
});

test('Warden can retry after host process lookup fails and enter coverage discovery through ps', t => {
    const {workspace, project, runtime, session, lease, command, env, startup, calls} = recoveryFixture(t);
    fs.rmdirSync(session);
    fs.rmdirSync(lease);
    fs.mkdirSync(path.join(project, 'app/etc'), {recursive: true});
    fs.writeFileSync(path.join(project, 'app/etc/env.php'), '<?php return [];\n');
    fs.appendFileSync(startup, 'OSTYPE=darwin\nif [[ $WARDEN_TEST_PS_FAIL == 1 ]]; then ps() { return 1; }; fi\n');
    // A runner selection left in the environment does not change Warden: only --cypress selects Cypress.
    const launch = (psFail, ...options) => spawnSync(command, [project, ...options], {encoding: 'utf8', timeout: 10000, env: {...env,
        WARDEN_TEST_ATTACH: '1', WARDEN_TEST_PS_FAIL: psFail, HTTP_RESPONSES: '["200"]', MAGELENS_STORE_RUNNER: 'cypress'}});
    const failed = launch('1');
    assert.equal(failed.status, 1, failed.stderr);
    assert.match(failed.stderr, /Could not identify the Warden coverage launcher process/);
    for (const entry of [session, lease, path.join(runtime, 'workflow.lock')]) assert.equal(fs.existsSync(entry), false);

    const result = launch('0');
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /entered Warden coverage discovery/);
    assert.doesNotMatch(result.stderr, /Restore incomplete/);
    assert.ok(calls().some(call => call.includes('docker/warden/overlay.cjs')));
    assert.ok(calls().some(call => call.includes('inputs') && call.includes('runner-playwright')));
    assert.ok(!calls().some(call => call.includes('runner-cypress')));
    for (const directory of ['cypress/screenshots', 'cypress/downloads']) {
        assert.ok(fs.statSync(path.join(workspace, directory)).isDirectory(), 'Mount source for the shared runner overlay');
    }
    for (const entry of [session, lease, path.join(runtime, 'workflow.lock')]) assert.equal(fs.existsSync(entry), false);

    for (const options of [['--cypress'], ['--include-machine-report', '--cypress']]) {
        const previous = calls().length;
        const cypress = launch('0', ...options);
        assert.equal(cypress.status, 1, cypress.stderr);
        assert.match(cypress.stderr, /entered Warden coverage discovery/, options.join(' '));
        const latest = calls().slice(previous);
        assert.ok(latest.some(call => call.includes('inputs') && call.includes('runner-cypress')));
        assert.ok(latest.some(call => call.includes('docker/warden/overlay.cjs') && call.at(-1) === 'cypress'));
        for (const entry of [session, lease, path.join(runtime, 'workflow.lock')]) assert.equal(fs.existsSync(entry), false);
    }
});

test('warden-coverage rejects a relative project path and unknown options before touching the project', () => {
    const command = path.resolve(__dirname, '../compose/bin/warden-coverage');
    for (const args of [[], ['shop'], ['/shop', '--start'], ['/shop', '--restore', 'extra'], ['/shop', '--cypress', '--restore'],
        ['/shop', '--restore', '--cypress'], ['/shop', '--cypress', '--cypress'], ['/shop', '--cypress', '--include-machine-report', 'extra'],
        ['/shop', '--include-machine-report', '--restore'], ['/shop', '--include-machine-report', '--include-machine-report']]) {
        const result = spawnSync(command, args, {encoding: 'utf8', env: {...process.env, PATH: '/usr/bin:/bin'}});
        assert.equal(result.status, 1, args.join(' '));
        assert.match(result.stderr, /Usage: bin\/warden-coverage/);
    }
    const help = spawnSync(command, ['--help'], {encoding: 'utf8', env: {...process.env, PATH: '/usr/bin:/bin'}});
    assert.equal(help.status, 0, help.stderr);
    assert.match(help.stdout, /^Usage: bin\/warden-coverage \/absolute\/warden\/project \(\[--cypress\] \[--include-machine-report\] \| --restore\)$/m);
});

for (const directory of ['coverage', '.nyc_output', 'cypress', 'cypress/screenshots', 'cypress/downloads']) {
    test(`Warden refuses a symlinked ${directory} directory before changing the project`, t => {
        const {workspace, project, runtime, session, lease, command, env, calls} = recoveryFixture(t);
        fs.rmdirSync(session);
        fs.rmdirSync(lease);
        fs.mkdirSync(path.join(project, 'app/etc'), {recursive: true});
        fs.writeFileSync(path.join(project, 'app/etc/env.php'), '<?php return [];\n');
        const target = path.join(workspace, directory);
        fs.mkdirSync(path.dirname(target), {recursive: true});
        fs.rmSync(target, {recursive: true, force: true});
        fs.symlinkSync(project, target);
        const before = fs.readdirSync(project);
        const result = spawnSync(command, [project], {encoding: 'utf8', timeout: 10000,
            env: {...env, WARDEN_TEST_ATTACH: '1', HTTP_RESPONSES: '["200"]'}});
        assert.equal(result.status, 1, result.stderr);
        assert.match(result.stderr, new RegExp(`directory ${directory} must not be a symlink`));
        assert.ok(!calls().some(call => ['up', 'build', 'tag'].some(action => call.includes(action))));
        assert.deepEqual(fs.readdirSync(project), before);
        for (const entry of [session, lease, path.join(runtime, 'workflow.lock')]) assert.equal(fs.existsSync(entry), false, entry);
    });
}

test('Warden recovery uses ps to distinguish active sessions from stale PIDs without Linux procfs', t => {
    const {runtime, session, lease, run, attached, startup, calls} = recoveryFixture(t);
    attached();
    fs.appendFileSync(startup, 'OSTYPE=darwin\n');
    const oldWorkflow = path.join(session, 'workflow');
    const workflow = path.join(session, 'workflow.lock');
    fs.renameSync(oldWorkflow, workflow);
    fs.unlinkSync(path.join(runtime, 'workflow.lock'));
    fs.symlinkSync(workflow, path.join(runtime, 'workflow.lock'));

    const launcher = path.join(session, 'pid');
    const coverage = path.join(session, 'coverage.pid');
    const identity = spawnSync('ps', ['-p', String(process.pid), '-o', 'lstart='],
        {env: {...process.env, LC_ALL: 'C'}, encoding: 'utf8'});
    assert.equal(identity.status, 0, identity.stderr);
    fs.writeFileSync(launcher, `${process.pid} ${identity.stdout.trim()}\n`);

    const active = run();
    assert.equal(active.status, 1, active.stderr);
    assert.match(active.stderr, /Coverage is still running/);
    assert.ok(fs.existsSync(lease));
    assert.ok(!calls().some(call => call.includes('up')));

    fs.writeFileSync(launcher, `${process.pid} Mon Jan  1 00:00:00 2001\n`);
    fs.copyFileSync(launcher, coverage);
    const restored = run();
    assert.equal(restored.status, 0, restored.stderr);
    assert.equal(fs.existsSync(path.join(runtime, 'workflow.lock')), false);
    assert.equal(fs.existsSync(session), false);
    assert.equal(fs.existsSync(lease), false);
});

for (const record of ['pid', 'coverage.pid']) {
    test(`Warden retains the active session when ps cannot check ${record}`, t => {
        const {runtime, session, lease, run, attached, startup, calls} = recoveryFixture(t);
        attached();
        const identity = spawnSync('ps', ['-p', String(process.pid), '-o', 'lstart='],
            {env: {...process.env, LC_ALL: 'C'}, encoding: 'utf8'});
        assert.equal(identity.status, 0, identity.stderr);
        fs.writeFileSync(path.join(session, record), `${process.pid} ${identity.stdout.trim()}\n`);
        fs.appendFileSync(startup, 'OSTYPE=darwin\nps() { return 1; }\n');

        const result = run();
        assert.equal(result.status, 1, result.stderr);
        assert.match(result.stderr, /Could not determine whether.*running.*session was retained/i);
        assert.ok(!calls().some(call => call[0] === 'compose' && (call.includes('up') || call.includes('start'))));
        for (const entry of [session, lease, path.join(runtime, 'workflow.lock')]) assert.ok(fs.existsSync(entry), entry);
    });
}

test('Warden recovery allows stock PHP startup to outlast the first 30 seconds of 502s', t => {
    const {session, run, attached, calls} = recoveryFixture(t);
    attached();
    const recovered = run(['502', '502', '502', '502', '200']);
    assert.equal(recovered.status, 0, recovered.stderr);
    assert.equal(calls().filter(call => call[0] === 'curl').length, 5);
    assert.equal(fs.existsSync(session), false);
});

test('Warden recovery waits through a Traefik 404 and requires a successful storefront response', t => {
    const {session, runtime, lease, run, attached, calls} = recoveryFixture(t);
    attached();
    const failed = run(['404']);
    assert.equal(failed.status, 1, failed.stderr);
    assert.match(failed.stderr, /did not become ready \(HTTP 404\)/);
    assert.ok(fs.existsSync(lease));
    assert.ok(fs.existsSync(path.join(runtime, 'workflow.lock')));
    assert.ok(fs.existsSync(path.join(session, 'coverage-cleaned')));
    const recovered = run(['404', '200']);
    assert.equal(recovered.status, 0, recovered.stderr);
    assert.equal(calls().filter(call => call.includes('curl')).length, 2);
    assert.equal(fs.existsSync(session), false);
    assert.equal(fs.existsSync(lease), false);
});

test('Warden recovers the storefront URL from Magento for sessions predating the saved URL', t => {
    const {session, run, attached, calls} = recoveryFixture(t);
    attached();
    fs.unlinkSync(path.join(session, 'url'));
    const recovered = run();
    assert.equal(recovered.status, 0, recovered.stderr);
    assert.deepEqual(calls().filter(call => call[0] === 'curl').map(call => call.at(-1)), ['https://app.shop.test/']);
    assert.equal(fs.existsSync(session), false);
});

test('Warden recovery follows same-origin storefront redirects to a successful response', t => {
    const {session, run, attached, calls} = recoveryFixture(t);
    attached();
    const destination = 'https://APP.SHOP.TEST:443/todo/';
    const result = run([['302', destination], '200']);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(calls().filter(call => call.includes('curl')).map(call => call.at(-1)),
        ['https://app.shop.test/', destination]);
    assert.equal(fs.existsSync(session), false);
});

test('Warden recovery rejects off-origin redirects and bounds same-origin redirect chains', t => {
    const {session, run, attached, calls} = recoveryFixture(t);
    attached();
    const root = 'https://app.shop.test/';
    for (const destination of ['https://other.shop.test/', 'http://app.shop.test/', 'https://app.shop.test:444/']) {
        const failed = run([['302', destination]]);
        assert.equal(failed.status, 1, failed.stderr);
        assert.match(failed.stderr, /did not become ready \(HTTP 302\)/);
        assert.ok(calls().filter(call => call.includes('curl')).every(call => call.at(-1) === root));
        assert.ok(fs.existsSync(session));
    }
    const loop = root + 'todo/';
    const repeated = run([['302', loop]]);
    assert.equal(repeated.status, 1, repeated.stderr);
    assert.deepEqual(calls().filter(call => call.includes('curl')).slice(0, 7).map(call => call.at(-1)),
        [root, loop, loop, loop, loop, loop, root]);
    assert.ok(fs.existsSync(session));
});

test('Warden recovery waits for the restarted database before cleaning fixtures', t => {
    const {workspace, runtime, session, lease, run, attached, calls} = recoveryFixture(t);
    attached();
    for (const marker of ['.runtime/hooks-active', '.runtime/runner-suite', 'coverage/.active-run']) {
        fs.writeFileSync(path.join(workspace, marker), 'interrupted\n');
    }
    fs.writeFileSync(path.join(session, 'coverage.pid'), '999999999 previous-boot\n');
    const recovered = run(['200'], 2);
    assert.equal(recovered.status, 0, recovered.stderr);
    assert.match(recovered.stdout, /Waiting for the Magento database before fixture cleanup/);
    assert.deepEqual(fs.readdirSync(path.join(runtime, 'pcov')), []);
    const commands = calls();
    const probes = commands.flatMap((call, index) => call.includes('timeout') ? [index] : []);
    assert.equal(probes.length, 3);
    const order = [commands.findIndex(call => call.includes('start') && call.at(-1) === 'opensearch'),
        commands.findIndex(call => call.includes('up') && call.at(-1) === 'php-fpm'),
        commands.findIndex(call => call.includes('/opt/application/collection.php')),
        ...probes,
        commands.findIndex(call => call.includes('/application/docker/php/project-hooks.php')),
        commands.findIndex(call => call.includes('up') && call.at(-1) === 'nginx')];
    assert.ok(order[0] >= 0 && order.every((index, i) => i === 0 || index > order[i - 1]), JSON.stringify(commands));
    for (const marker of [path.join(workspace, 'coverage/.active-run'), path.join(runtime, 'hooks-active'),
        path.join(runtime, 'runner-suite'), path.join(runtime, 'workflow.lock'), session, lease]) {
        assert.equal(fs.existsSync(marker), false, marker);
    }
});

test('Warden retains pending fixture cleanup if the database stays unavailable', t => {
    const {runtime, session, lease, run, attached, calls} = recoveryFixture(t);
    attached();
    fs.writeFileSync(path.join(runtime, 'hooks-active'), 'interrupted\n');
    const failed = run(['200'], 100);
    assert.equal(failed.status, 1, failed.stderr);
    assert.match(failed.stderr, /database did not become ready for fixture cleanup/);
    assert.ok(!calls().some(call => call.includes('/application/docker/php/project-hooks.php')));
    assert.ok(!calls().some(call => call.includes('up') && call.at(-1) === 'nginx'));
    for (const marker of [path.join(runtime, 'hooks-active'), path.join(runtime, 'workflow.lock'), session, lease]) {
        assert.ok(fs.existsSync(marker), marker);
    }
});

test('Warden reclaims incomplete reservations while respecting active and foreign ownership', t => {
    const {workspace, project, runtime, session, lease, command, env, run} = recoveryFixture(t);
    const empty = run();
    assert.equal(empty.status, 0, empty.stderr);
    assert.equal(fs.existsSync(session), false);
    assert.equal(fs.existsSync(lease), false);

    fs.mkdirSync(session);
    fs.mkdirSync(lease);
    const busy = spawnSync('flock', ['-n', runtime, command, project, '--restore'], {env, encoding: 'utf8'});
    assert.equal(busy.status, 1, busy.stderr);
    assert.match(busy.stderr, /reserving or restoring/);
    assert.ok(fs.existsSync(session));
    fs.writeFileSync(path.join(lease, 'workspace'), project + '\n');
    const foreign = run();
    assert.equal(foreign.status, 1, foreign.stderr);
    assert.ok(fs.existsSync(session));
    assert.equal(fs.readFileSync(path.join(lease, 'workspace'), 'utf8'), project + '\n');

    fs.writeFileSync(path.join(lease, 'workspace'), workspace + '\n');
    fs.writeFileSync(path.join(session, 'project'), project + '\n');
    const missingName = run();
    assert.equal(missingName.status, 0, missingName.stderr);
    assert.equal(fs.existsSync(session), false);
    assert.equal(fs.existsSync(lease), false);
});
