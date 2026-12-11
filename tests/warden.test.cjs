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

test('Warden uses the exact adapter from the pinned Core package', () => {
    const core = require.resolve('@magelens/core/environmentAdapter/v1/warden.sh');
    assert.deepEqual(fs.readFileSync(core), fs.readFileSync(path.resolve(__dirname, '../compose/docker/warden/adapter.sh')));
});

test('PHP and nginx share disposable source and static files, and the runner reads the original source', () => {
    const workspace = '/work/magelens';
    const source = '/shop/web';
    const nginx = 'sha256:' + 'a'.repeat(64);
    const {services} = overlay({workspace, source, runner: 'runner', php: 'php', nginx, url: 'https://app.shop.test',
        address: '172.20.0.5', uid: 1000, gid: 1000}, ['app/code/Example/Module']);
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
    fs.writeFileSync(path.join(project, '.env'), 'WARDEN_ENV_NAME=shop\nWARDEN_ENV_TYPE=magento2\n');
    for (const file of ['dependencies.yaml', 'bin/common', 'bin/dependencies', 'bin/coverage-cleanup',
        'bin/warden-coverage', 'docker/warden/adapter.sh', 'docker/warden/magelens-warden-compose',
        'docker/php/storefront-ready.sh', 'docker/php/store-preflight.php']) {
        const target = path.join(workspace, file);
        fs.mkdirSync(path.dirname(target), {recursive: true});
        fs.copyFileSync(path.resolve(__dirname, '../compose', file), target);
    }
    // Keep the 30-second readiness deadline test deterministic.
    const startup = path.join(dir, 'bash-env');
    fs.writeFileSync(startup, 'sleep() { SECONDS=$((SECONDS + 10)); }\n');
    fs.writeFileSync(path.join(dir, 'warden'), `#!/bin/bash
[[ $1 == env ]] || exit 2
shift
exec "$DOCKER_COMPOSE_COMMAND" --project-directory "$MAGELENS_WARDEN_PROJECT" -p shop -f stock.yml "$@"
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
if (command === 'compose') {
    if (subcommand === 'version') { console.log('2.24.4'); process.exit(); }
    let offset = 5;
    while (args[offset] === '-f') offset += 2;
    const [action, ...options] = args.slice(offset);
    if (action === 'ps') console.log((options.at(-1) === 'php-fpm' ? '1' : '2').repeat(12));
    else if (action === 'exec') {
        if (options[1] === 'runner') process.exit(1); // The runner is stopped.
        if (options[2] === 'bash' && options[3] === '-s') {
            const result = spawnSync('bash', options.slice(3), {input: fs.readFileSync(0), encoding: 'utf8'});
            process.stdout.write(result.stdout);
            process.stderr.write(result.stderr);
            process.exit(result.status ?? 1);
        } else if (options.length === 3 && options[2] === 'php') {
            if (fs.readFileSync(0, 'utf8') !== fs.readFileSync(__dirname + '/workspace/docker/php/store-preflight.php', 'utf8')) process.exit(2);
            console.log('https://app.shop.test/');
        } else if (options[2] === 'timeout') {
            if (databaseProbes() <= unavailable) process.exit(1);
        } else if (options.includes('/application/docker/php/collection.php')) {
            fs.unlinkSync(__dirname + '/workspace/coverage/.active-run');
        } else if (options.includes('/application/docker/php/project-hooks.php')) {
            if (databaseProbes() <= unavailable) process.exit(1);
        } else process.exit(2);
    } else if (!['up', 'start'].includes(action)) process.exit(2);
} else if (command === 'inspect') {
    console.log('sha256:' + (args.at(-1) === '1'.repeat(12) ? 'a' : 'b').repeat(64));
} else if (command === 'ps' && subcommand === '-aq') console.log('3'.repeat(12));
else if (!['info', 'network', 'image', 'ps', 'rm'].includes(command)) process.exit(2);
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
    return {workspace, project, runtime, session, lease, command, env, run, attached,
        calls: () => fs.readFileSync(trace, 'utf8').trim().split('\n').map(JSON.parse)};
}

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
    const commands = calls();
    const probes = commands.flatMap((call, index) => call.includes('timeout') ? [index] : []);
    assert.equal(probes.length, 3);
    const order = [commands.findIndex(call => call.includes('start') && call.at(-1) === 'opensearch'),
        commands.findIndex(call => call.includes('up') && call.at(-1) === 'php-fpm'),
        commands.findIndex(call => call.includes('/application/docker/php/collection.php')),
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
