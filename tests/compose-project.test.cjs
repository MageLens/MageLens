// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {projectFile} = require('./project-path.cjs');
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');

function workspace(t, content = '') {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'magelens-project-'));
    t.after(() => fs.rmSync(root, {recursive: true, force: true}));
    for (const file of ['install.sh', 'dependencies.yaml', 'docker/php/sync-source.php', 'bin/install', 'bin/common', 'bin/dependencies',
        'bin/compose-project', 'bin/application-compose', 'bin/expose-tools', 'bin/runner', 'bin/run-coverage', 'bin/coverage-cleanup']) {
        fs.mkdirSync(path.dirname(path.join(root, file)), {recursive: true});
        fs.copyFileSync(projectFile(file), path.join(root, file));
    }
    fs.mkdirSync(path.join(root, '.runtime'));
    fs.mkdirSync(path.join(root, 'commands'));
    if (content) fs.writeFileSync(path.join(root, '.env'), content, {mode: 0o600});
    fs.writeFileSync(path.join(root, 'commands/git'), '#!/bin/sh\nexit 29\n', {mode: 0o755});
    fs.writeFileSync(path.join(root, 'commands/docker'), `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args[0] === 'info') process.exit(0);
if (args[0] === 'ps') {
    if (process.env.TEST_STANDALONE && !args.includes('label=com.docker.compose.config-hash')) console.log('runner');
    if (process.env.TEST_CHECKOUT) console.log('runner\\t' + process.env.TEST_CHECKOUT);
    process.exit(Number(process.env.TEST_INSPECT_EXIT || 0));
}
if (args[0] === 'volume') {
    if (args[1] === 'create') fs.writeFileSync('created-volume', args.at(-1));
    if (args[1] === 'ls' && process.env.TEST_EXISTING_VOLUME) console.log(process.env.COMPOSE_PROJECT_NAME + '_dbdata');
    if (args[1] === 'inspect') console.log(process.env.TEST_VOLUME_OWNER ?? fs.realpathSync(process.cwd()));
    process.exit(0);
}
if (args.includes('version')) {console.log('2.24.4'); process.exit(0);}
if (args.includes('/sync-source.php')) {
    // Run the real detector with the two container paths mapped to this fixture.
    const result = require('node:child_process').spawnSync('php', ['docker/php/sync-source.php', args.at(-2), 'src'], {stdio: 'inherit'});
    if (result.error) throw result.error;
    process.exit(result.status);
}
fs.appendFileSync('calls.jsonl', JSON.stringify({args, project: process.env.COMPOSE_PROJECT_NAME}) + '\\n');
process.exit(Number(process.env.TEST_DOCKER_EXIT || 0));
`, {mode: 0o755});
    const run = (script, args = [], env = {}) => spawnSync('bash', [script, ...args], {
        cwd: root, encoding: 'utf8', env: {...process.env, COMPOSE_PROJECT_NAME: '', APPLICATION_DOMAIN: '',
            PATH: `${root}/commands:${process.env.PATH}`, ...env}
    });
    const read = file => fs.readFileSync(path.join(root, file), 'utf8');
    const write = (file, value) => fs.writeFileSync(path.join(root, file), value);
    const resolve = (requested = '', env = {}) => run('-c', [
        'ROOT=$PWD; source bin/compose-project; resolve_compose_project "$1" && printf "%s" "$COMPOSE_PROJECT_NAME"', 'test', requested
    ], env);
    // Stop at the network boundary, after configuration but before installing services.
    const install = (args = [], env = {}) => run('install.sh', ['--container-only', ...args], env);
    return {root, run, read, write, resolve, install};
}

test('new projects follow argument, environment, saved name, default precedence without changing domain or ports', t => {
    for (const [content, argument, env, expected] of [
        ['', [], {}, 'magelens'],
        ['COMPOSE_PROJECT_NAME=saved-shop\n', [], {}, 'saved-shop'],
        ['COMPOSE_PROJECT_NAME=saved-shop\n', [], {COMPOSE_PROJECT_NAME: 'env-shop'}, 'env-shop'],
        ['COMPOSE_PROJECT_NAME=saved-shop\n', ['--project-name', 'client-shop'], {COMPOSE_PROJECT_NAME: 'env-shop'}, 'client-shop'],
        ['', ['--project-name=9_client-shop'], {}, '9_client-shop']
    ]) {
        const f = workspace(t, content + 'APPLICATION_DOMAIN=independent.test\nAPPLICATION_PORT=18080\nAPPLICATION_HTTPS_PORT=18443\nRUNNER_VIEW_PORT=16080\n');
        const result = f.install(argument, env);
        assert.equal(result.status, 29, result.stderr);
        assert.equal(f.read('.runtime/compose-project-name'), expected + '\n');
        assert.match(f.read('.env'), new RegExp(`^COMPOSE_PROJECT_NAME=${expected}$`, 'm'));
        assert.match(f.read('.env'), /^APPLICATION_DOMAIN=independent.test$/m);
        assert.match(f.read('.env'), /^APPLICATION_PORT=18080\nAPPLICATION_HTTPS_PORT=18443\nRUNNER_VIEW_PORT=16080$/m);
        assert.equal(fs.statSync(path.join(f.root, '.env')).mode & 0o777, 0o600);
        const saved = f.read('.env');
        assert.equal(f.install().status, 29);
        assert.equal(f.read('.env'), saved, 'Interrupted installation reuses its saved name');
        assert.equal(f.resolve().stdout, expected);
        assert.equal(fs.existsSync(path.join(f.root, '.runtime/workflow.lock')), false);
    }
});

test('fresh installation without .env retains default ports and project name', t => {
    const f = workspace(t);
    assert.equal(f.install().status, 29);
    assert.match(f.read('.env'), /^COMPOSE_PROJECT_NAME=magelens$/m);
    assert.match(f.read('.env'), /^APPLICATION_PORT=80\nAPPLICATION_HTTPS_PORT=443\nRUNNER_VIEW_PORT=6080$/m);
});

test('an unnamed project uses the configured default regardless of directory and installation markers', t => {
    const f = workspace(t, 'APPLICATION_PORT=18080\n');
    f.write('.runtime/installed', '3\n');
    f.write('.runtime/install-profile', 'luma cypress magento\n');
    const expected = 'magelens';
    assert.equal(f.resolve().stdout, expected);
    assert.equal(f.install().status, 29);
    assert.equal(f.read('.runtime/compose-project-name'), expected + '\n');
    assert.match(f.read('.env'), new RegExp(`^COMPOSE_PROJECT_NAME=${expected}$`, 'm'));
});

test('reinstall records the installed PHP series of a legacy profile unless PHP is selected explicitly', t => {
    for (const [installArgs, expected] of [[[], '8.5'], [['--php', '8.4'], '8.4']]) {
        const f = workspace(t, 'COMPOSE_PROJECT_NAME=client-shop\n');
        f.write('.runtime/installed', '7\n');
        f.write('.runtime/install-profile', 'luma cypress magento\n');
        f.write('.runtime/compose-project-name', 'client-shop\n');
        f.write('.runtime/php-base.Dockerfile', 'FROM php:8.5.13-fpm-bookworm AS base\n');
        const result = f.install(installArgs);
        assert.equal(result.status, 29, result.stderr);
        assert.equal(f.read('.runtime/install-profile'), `luma cypress magento ${expected} fast\n`);
    }
});

test('literal quoted dotenv names, comments, CRLF and duplicate keys are normalized without executing code', t => {
    const f = workspace(t, 'COMPOSE_PROJECT_NAME=old\r\n COMPOSE_PROJECT_NAME = "client_shop-2"\t# comment\r\nUNRELATED=$(touch should-not-exist)\n');
    assert.equal(f.resolve().stdout, 'client_shop-2');
    assert.equal(f.install().status, 29);
    assert.equal(f.read('.env').match(/^COMPOSE_PROJECT_NAME=/gm).length, 1);
    assert.match(f.read('.env'), /^UNRELATED=\$\(touch should-not-exist\)$/m);
    assert.equal(fs.existsSync(path.join(f.root, 'should-not-exist')), false);
});

test('invalid and missing project names fail before mutating configuration or installation state', t => {
    const f = workspace(t, 'COMPOSE_PROJECT_NAME=client-shop\n');
    f.write('.runtime/installed', '3\n');
    f.write('.runtime/install-profile', 'luma cypress magento\n');
    const original = f.read('.env');
    for (const args of [['--project-name'], ['--project-name', ''], ['--project-name='], ['--project-name', '--mageos'],
        ...['Uppercase', '-shop', '_shop', 'shop.test', 'two shops', '../shop', '$(touch should-not-exist)', 'éshop', 'shop\nnext'].map(name => ['--project-name', name])]) {
        const result = f.install(args);
        assert.notEqual(result.status, 0, JSON.stringify(args));
        assert.match(result.stderr, /project name|--project-name requires/);
        assert.equal(f.read('.env'), original);
        assert.equal(f.read('.runtime/installed'), '3\n');
        assert.equal(f.read('.runtime/install-profile'), 'luma cypress magento\n');
        assert.equal(fs.existsSync(path.join(f.root, '.runtime/workflow.lock')), false);
    }
    assert.notEqual(f.resolve('', {COMPOSE_PROJECT_NAME: 'INVALID'}).status, 0);
    f.write('.env', 'COMPOSE_PROJECT_NAME=$(touch should-not-exist)\n');
    assert.notEqual(f.resolve().status, 0);
    assert.equal(fs.existsSync(path.join(f.root, 'should-not-exist')), false);
});

test('installed and legacy projects reject renames and preserve state; matching explicit names override a conflicting shell', t => {
    for (const tracked of [false, true]) {
        const f = workspace(t, 'COMPOSE_PROJECT_NAME=client-shop\n');
        f.write('.runtime/installed', '3\n');
        f.write('.runtime/install-profile', 'luma cypress magento\n');
        if (tracked) f.write('.runtime/compose-project-name', 'client-shop\n');
        for (const [args, env] of [[['--project-name', 'other-shop'], {}], [[], {COMPOSE_PROJECT_NAME: 'other-shop'}]]) {
            const result = f.install(args, env);
            assert.equal(result.status, 1);
            assert.match(result.stderr, /different database volumes/);
            assert.match(result.stderr, /separate directory/);
            assert.equal(f.read('.env'), 'COMPOSE_PROJECT_NAME=client-shop\n');
            assert.equal(f.read('.runtime/installed'), '3\n');
            assert.equal(f.read('.runtime/install-profile'), 'luma cypress magento\n');
        }
        assert.equal(fs.existsSync(path.join(f.root, '.runtime/compose-project-name')), tracked);
        for (const [args, env] of [[['-p', 'other-shop', 'up'], {}], [['up'], {COMPOSE_PROJECT_NAME: 'other-shop'}]]) {
            const result = f.run('bin/application-compose', args, env);
            assert.equal(result.status, 1);
            assert.match(result.stderr, /different database volumes/);
        }
        assert.equal(f.install(['--project-name', 'client-shop'], {COMPOSE_PROJECT_NAME: 'other-shop'}).status, 29);
        assert.equal(f.read('.runtime/compose-project-name'), 'client-shop\n');
        f.write('.env', 'COMPOSE_PROJECT_NAME=edited-shop\n');
        assert.equal(f.resolve().status, 1, 'A manual .env edit cannot silently change the recorded project');
    }
});

test('exposing upstream tools omits Blackfire and retires only an unchanged helper', t => {
    const f = workspace(t);
    const upstream = '.runtime/docker-magento/compose';
    for (const child of ['bin', 'lib', 'env']) fs.mkdirSync(path.join(f.root, upstream, child), {recursive: true});
    const helper = '#!/bin/sh\necho blackfire\n';
    f.write(upstream + '/bin/blackfire', helper);
    f.write(upstream + '/env/blackfire.env', 'fixture');
    f.write(upstream + '/bin/status', '#!/bin/sh\n');
    const expose = () => {
        const result = f.run('bin/expose-tools');
        assert.equal(result.status, 0, result.stderr);
        assert.equal(f.read('bin/status'), '#!/bin/sh\n');
    };
    expose();
    assert.ok(!fs.existsSync(path.join(f.root, 'bin/blackfire')));
    assert.ok(!fs.existsSync(path.join(f.root, 'env/blackfire.env')));
    f.write('bin/blackfire', helper);
    f.write('env/blackfire.env', 'local');
    expose();
    assert.ok(!fs.existsSync(path.join(f.root, 'bin/blackfire')));
    assert.equal(f.read('env/blackfire.env'), 'local');
    f.write('bin/blackfire', 'custom');
    expose();
    assert.equal(f.read('bin/blackfire'), 'custom');
});

test('service, runner and coverage entry points reuse the saved project and reject conflicting overrides', t => {
    const f = workspace(t, 'COMPOSE_PROJECT_NAME=client-shop\n');
    for (const child of ['bin', 'lib', 'env']) fs.mkdirSync(path.join(f.root, '.runtime/docker-magento/compose', child), {recursive: true});
    f.write('.runtime/docker-magento/compose/bin/stop', '#!/bin/sh\nexec bin/docker-compose stop "$@"\n');
    f.write('.runtime/docker-magento/compose/env/local.env', 'TEST=1\n');
    assert.equal(f.run('bin/expose-tools').status, 0);
    f.write('.runtime/installed', '11\n');
    f.write('.runtime/coverage-profile', '1 application cypress managed\n' + fs.realpathSync(f.root) + '\n');
    f.write('.runtime/install-profile', 'luma cypress magento\n');
    f.write('.runtime/compose-project-name', 'client-shop\n');
    for (const [script, args] of [['bin/application-compose', ['stop']], ['bin/start', []], ['bin/stop', []],
        ['bin/runner', ['node', '-p', '1 + 1']], ['bin/run-coverage', []]]) {
        f.write('calls.jsonl', '');
        const result = f.run(script, args, {TEST_DOCKER_EXIT: '23'});
        assert.notEqual(result.status, 0, 'Return the container failure');
        const calls = f.read('calls.jsonl').trim().split('\n').map(JSON.parse);
        assert.ok(calls.length > 0);
        assert.ok(calls.every(call => call.project === 'client-shop'), script);
        f.write('calls.jsonl', '');
        const rejected = f.run(script, args, {COMPOSE_PROJECT_NAME: 'other-shop'});
        assert.notEqual(rejected.status, 0);
        assert.match(rejected.stderr, /different database volumes/);
        assert.equal(f.read('calls.jsonl'), '', 'No Compose command may target the other project');
    }
    for (const args of [['-p', 'other-shop', 'down'], ['--profile', '*', '--project-name=other-shop', 'down'], ['-pother-shop', 'stop']]) {
        assert.match(f.run('bin/application-compose', args).stderr, /different database volumes/);
    }
    assert.equal(f.run('bin/application-compose', ['--project-name', 'client-shop', 'ps'], {COMPOSE_PROJECT_NAME: 'other-shop'}).status, 0);
});

for (const [description, {args = [], profile, project}, expected] of [
    ['a new installation defaults to Mage-OS', {}, 'mageos'],
    ['--magento selects Magento Open Source', {args: ['--magento']}, 'magento'],
    ['--mageos still selects Mage-OS', {args: ['--mageos']}, 'mageos'],
    ['a saved Magento installation keeps its platform', {profile: 'luma cypress magento 8.5 fast'}, 'magento'],
    ['a saved Mage-OS installation keeps its platform', {profile: 'luma cypress mageos 8.5 fast'}, 'mageos'],
    ['a profile without a platform belongs to Magento', {profile: 'luma cypress'}, 'magento'],
    ['a copied Magento project', {project: {name: 'magento/project-community-edition'}}, 'magento'],
    ['a copied Magento project without a package name', {project: {require: {'magento/product-community-edition': '2.4.9'}}}, 'magento'],
    ['a copied Mage-OS project', {project: {name: 'mage-os/project-community-edition'}}, 'mageos'],
    ['a renamed Mage-OS project', {project: {name: 'acme/shop', require: {'mage-os/product-community-edition': '4.0.0'}}}, 'mageos'],
    ['an escaped Mage-OS project name', {project: '{"name":"mage-os\\/project-community-edition"}'}, 'mageos'],
    ['an escaped Mage-OS requirement', {project: '{"require":{"mage-os\\/product-community-edition":"4.0.0"}}'}, 'mageos'],
    ['a Magento project with unrelated Mage-OS references', {project: {
        require: {'magento/product-community-edition': '2.4.9', 'mage-os/module-example': '^1.0'},
        conflict: {'mage-os/product-community-edition': '*'}
    }}, 'magento'],
    ['a Magento project with a nested Mage-OS package', {project: {
        require: {'magento/product-community-edition': '2.4.9'},
        repositories: [{type: 'package', package: {name: 'mage-os/module-example'}}]
    }}, 'magento']
]) {
    test(`platform selection: ${description}`, t => {
        const f = workspace(t);
        if (profile) f.write('.runtime/install-profile', profile + '\n');
        if (profile || project) fs.mkdirSync(path.join(f.root, 'src'));
        if (profile) f.write('src/.application-source-ready', '');
        if (project) f.write('src/composer.json', typeof project === 'string' ? project : JSON.stringify(project, null, 4));
        const result = f.install(args);
        assert.equal(result.status, 29, result.stderr);
        assert.equal(f.read('.runtime/install-profile').split(' ')[2], expected);
    });
}

for (const [platform, other, vendor] of [['magento', 'mageos', 'magento'], ['mageos', 'magento', 'mage-os']]) {
    test('a copied ' + platform + ' project rejects the wrong flag before saving and recovers on retry', t => {
        const f = workspace(t);
        fs.mkdirSync(path.join(f.root, 'src'));
        f.write('src/composer.json', JSON.stringify({name: vendor + '/project-community-edition'}));
        const result = f.install(['--' + other]);
        assert.equal(result.status, 1);
        assert.match(result.stderr, /different platform/);
        assert.equal(fs.existsSync(path.join(f.root, '.runtime/install-profile')), false);
        assert.equal(fs.existsSync(path.join(f.root, '.env')), false);
        assert.equal(fs.existsSync(path.join(f.root, '.runtime/compose-project-name')), false);
        assert.equal(f.install().status, 29);
        assert.equal(f.read('.runtime/install-profile').split(' ')[2], platform);

        // Earlier installers persisted the rejected choice before checking the source.
        f.write('.runtime/install-profile', 'luma cypress ' + other + ' 8.4 fast\n');
        assert.equal(f.install().status, 29);
        assert.equal(f.read('.runtime/install-profile'), 'luma cypress ' + platform + ' 8.4 fast\n');
    });
}

test('a copied source-ready tree without a profile still validates the platform before saving', t => {
    const f = workspace(t);
    fs.mkdirSync(path.join(f.root, 'src'));
    f.write('src/.application-source-ready', '');
    f.write('src/composer.json', '{"name":"magento/project-community-edition"}');
    const result = f.install(['--mageos']);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /different platform/);
    assert.equal(fs.existsSync(path.join(f.root, '.runtime/install-profile')), false);
    assert.equal(f.install().status, 29);
    assert.equal(f.read('.runtime/install-profile'), 'luma cypress magento 8.5 fast\n');
});

test('a changed Composer platform cannot overwrite an installed profile or clear the installed marker', t => {
    const f = workspace(t);
    const profile = 'hyva playwright mageos 8.4 debug\n';
    f.write('.runtime/install-profile', profile);
    f.write('.runtime/installed', '7\n');
    fs.mkdirSync(path.join(f.root, 'src'));
    f.write('src/.application-source-ready', '');
    f.write('src/composer.json', '{"name":"magento/project-community-edition"}');
    const result = f.install();
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /different platform/);
    assert.equal(f.read('.runtime/install-profile'), profile);
    assert.equal(f.read('.runtime/installed'), '7\n');
});

const dependencies = fs.readFileSync(projectFile('dependencies.yaml'), 'utf8');
const magentoOrigin = '/bootstrap/magento-' + dependencies.match(/^MAGENTO_VERSION: "([^"]+)"/m)[1];
const mageosOrigin = '/bootstrap/mageos-' + dependencies.match(/^MAGEOS_VERSION: "([^"]+)"/m)[1];

test('an interrupted source copy keeps its platform even before composer.json arrives', t => {
    const f = workspace(t);
    f.write('.runtime/install-profile', 'luma cypress magento 8.4 fast\n');
    fs.mkdirSync(path.join(f.root, 'src'));
    f.write('src/.application-source-copying', magentoOrigin + '\n');
    const result = f.install(['--mageos']);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /changing platforms in place/);
    assert.equal(f.read('.runtime/install-profile'), 'luma cypress magento 8.4 fast\n');
    assert.equal(f.install().status, 29);
});

for (const [origin, platform, other] of [
    [magentoOrigin, 'magento', 'mageos'],
    [mageosOrigin, 'mageos', 'magento'],
    ['/opt/magento', 'magento', 'mageos'],
    ['/legacy', 'magento', 'mageos']
]) {
    test('an interrupted copy from ' + origin + ' recovers without a profile or composer.json', t => {
        const f = workspace(t);
        fs.mkdirSync(path.join(f.root, 'src'));
        f.write('src/.application-source-copying', origin + '\n');
        const conflict = f.run('bin/install', ['--container-only', '--' + other]);
        assert.equal(conflict.status, 1, conflict.stderr);
        assert.match(conflict.stderr, /changing platforms in place/);
        for (const file of ['.env', '.runtime/install-profile', '.runtime/compose-project-name']) {
            assert.equal(fs.existsSync(path.join(f.root, file)), false, file);
        }
        assert.equal(f.install().status, 29);
        assert.equal(f.read('.runtime/install-profile').split(' ')[2], platform);
        assert.equal(f.install(['--' + platform]).status, 29);
        assert.equal(f.read('src/.application-source-copying'), origin + '\n');
    });
}

test('an interrupted copy rejects an unknown origin or conflicting platform evidence before saving', t => {
    for (const [origin, profile, composer] of [
        [magentoOrigin + '/other'],
        [magentoOrigin, 'luma cypress mageos 8.5 fast\n'],
        [magentoOrigin, null, '{"name":"mage-os/project-community-edition"}']
    ]) {
        const f = workspace(t);
        fs.mkdirSync(path.join(f.root, 'src'));
        f.write('src/.application-source-copying', origin + '\n');
        if (profile) f.write('.runtime/install-profile', profile);
        if (composer) f.write('src/composer.json', composer);
        const result = f.install();
        assert.equal(result.status, 1, result.stderr);
        assert.match(result.stderr, /source copy|different platform/);
        assert.equal(f.read('src/.application-source-copying'), origin + '\n');
        if (profile) assert.equal(f.read('.runtime/install-profile'), profile);
        else assert.equal(fs.existsSync(path.join(f.root, '.runtime/install-profile')), false);
        assert.equal(fs.existsSync(path.join(f.root, '.env')), false);
    }
});

test('a symlink cannot supply the source copy origin', t => {
    const f = workspace(t);
    fs.mkdirSync(path.join(f.root, 'src'));
    f.write('origin', magentoOrigin + '\n');
    fs.symlinkSync('../origin', path.join(f.root, 'src/.application-source-copying'));
    const result = f.install();
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /Invalid source copy marker/);
    assert.equal(fs.existsSync(path.join(f.root, '.runtime/install-profile')), false);
});

test('an installation without a profile or Composer metadata cannot silently become Mage-OS', t => {
    const f = workspace(t);
    f.write('.runtime/installed', '2\n');
    const result = f.install();
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /cannot determine the platform/i);
    assert.equal(f.read('.runtime/installed'), '2\n');
    assert.equal(fs.existsSync(path.join(f.root, '.runtime/install-profile')), false);
});

test('invalid Composer JSON cannot create a platform profile', t => {
    const f = workspace(t);
    fs.mkdirSync(path.join(f.root, 'src'));
    f.write('src/composer.json', '{');
    const result = f.install();
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /composer\.json/);
    assert.equal(fs.existsSync(path.join(f.root, '.runtime/install-profile')), false);
});

test('--magento and --mageos cannot be combined', t => {
    for (const args of [['--magento', '--mageos'], ['--mageos', '--magento']]) {
        const f = workspace(t);
        const result = f.install(args);
        assert.equal(result.status, 1);
        assert.match(result.stderr, /Choose either --magento or --mageos/);
        assert.equal(fs.existsSync(path.join(f.root, '.runtime/install-profile')), false);
    }
});

test('installer help documents project-name input and precedence without Docker', t => {
    const f = workspace(t);
    fs.writeFileSync(path.join(f.root, 'commands/docker'), '#!/bin/sh\nexit 98\n');
    const result = f.run('install.sh', ['--help']);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /--project-name NAME/);
    assert.match(result.stdout, /environment > saved .env > magelens/);
    assert.match(result.stdout, /Default: Mage-OS, Luma and Cypress/);
    assert.match(result.stdout, /--magento selects Magento Open Source, which requires Magento Marketplace keys/);
    assert.equal(fs.existsSync(path.join(f.root, '.env')), false);
});

test('another checkout using the same project is rejected before coverage, service or installation changes', t => {
    const f = workspace(t, 'COMPOSE_PROJECT_NAME=client-shop\n');
    const other = workspace(t);
    f.write('.runtime/installed', '11\n');
    f.write('.runtime/coverage-profile', '1 application cypress managed\n' + fs.realpathSync(f.root) + '\n');
    f.write('.runtime/install-profile', 'luma cypress magento\n');
    f.write('.runtime/compose-project-name', 'client-shop\n');
    fs.mkdirSync(path.join(f.root, 'coverage'));
    f.write('coverage/project-fixtures.json', '{"preserve":true}');
    for (const [script, args] of [['bin/run-coverage', []], ['bin/application-compose', ['stop']],
        ['bin/application-compose', ['up', '-d']], ['install.sh', ['--container-only']]]) {
        f.write('calls.jsonl', '');
        const result = f.run(script, args, {TEST_CHECKOUT: other.root});
        assert.notEqual(result.status, 0, result.stderr);
        assert.match(result.stderr, /another checkout/);
        assert.ok(result.stderr.includes(other.root));
        assert.equal(f.read('calls.jsonl'), '', 'No Compose action may reach the other application');
        assert.equal(f.read('coverage/project-fixtures.json'), '{"preserve":true}');
        assert.equal(f.read('.runtime/installed'), '11\n');
        assert.equal(f.read('.runtime/install-profile'), 'luma cypress magento\n');
        assert.equal(f.read('.env'), 'COMPOSE_PROJECT_NAME=client-shop\n');
        assert.equal(fs.existsSync(path.join(f.root, '.runtime/workflow.lock')), false);
    }
});

test('a standalone container inheriting runner image labels does not hide a genuine checkout conflict', t => {
    const f = workspace(t);
    const inherited = {TEST_STANDALONE: '1'};
    const matching = f.run('bin/application-compose', ['ps'], {...inherited, TEST_CHECKOUT: f.root});
    assert.equal(matching.status, 0, matching.stderr);
    const conflict = f.run('bin/application-compose', ['ps'], {...inherited, TEST_CHECKOUT: workspace(t).root});
    assert.notEqual(conflict.status, 0);
    assert.match(conflict.stderr, /another checkout/);
});

test('matching checkout labels and filesystem aliases still allow Compose commands', t => {
    const f = workspace(t, 'COMPOSE_PROJECT_NAME=client-shop\n');
    const alias = path.join(f.root, 'checkout-alias');
    fs.symlinkSync(f.root, alias, 'dir');
    for (const directory of [f.root, alias]) {
        const result = f.run('bin/application-compose', ['ps'], {TEST_CHECKOUT: directory});
        assert.equal(result.status, 0, result.stderr);
    }
});

test('container lookup failure prevents Compose actions', t => {
    const f = workspace(t, 'COMPOSE_PROJECT_NAME=client-shop\n');
    const result = f.run('bin/application-compose', ['stop'], {TEST_INSPECT_EXIT: '23'});
    assert.notEqual(result.status, 0);
    assert.equal(fs.existsSync(path.join(f.root, 'calls.jsonl')), false);
});

test('configuration rendering does not require ownership of running containers', t => {
    const f = workspace(t, 'COMPOSE_PROJECT_NAME=client-shop\n');
    const result = f.run('bin/application-compose', ['config'], {TEST_CHECKOUT: '/another/checkout'});
    assert.equal(result.status, 0, result.stderr);
    const calls = f.read('calls.jsonl').trim().split('\n').map(JSON.parse);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].args.at(-1), 'config');
});

test('a migrated workspace supports ordinary installation and routes mysql to the saved schema', t => {
    const f = workspace(t, 'COMPOSE_PROJECT_NAME=copy\nAPPLICATION_DOMAIN=copy.test\n');
    fs.copyFileSync(projectFile('bin/install-markshust'), path.join(f.root, 'bin/install-markshust'));
    for (const child of ['src/app/etc', 'src/vendor', '.runtime/markshust', '.runtime/docker-magento/compose/bin',
        '.runtime/docker-magento/compose/env', '.runtime/docker-magento/compose/lib']) {
        fs.mkdirSync(path.join(f.root, child), {recursive: true});
    }
    for (const file of ['.magelens-markshust', '.magelens-imported', '.application-source-ready',
        'app/etc/env.php', 'app/etc/config.php', 'composer.json', 'composer.lock', 'vendor/autoload.php']) f.write('src/' + file, 'local');
    f.write('.runtime/docker-magento/compose/bin/mysql', '#!/bin/sh\nexit 99\n');
    f.write('.runtime/docker-magento/compose/env/local.env', 'TEST=1\n');
    f.write('.runtime/install-profile', 'luma cypress magento 8.5 debug\n');
    f.write('.runtime/compose-project-name', 'copy\n');
    f.write('.runtime/markshust/plan', '/removed-source\n');
    const schema = 'ml0123456789abcdef';
    f.write('.runtime/markshust/database', schema + '\n');
    const install = f.install(['--debug']);
    assert.equal(install.status, 29, install.stderr); // Reached the normal Git fetch boundary.
    assert.equal(f.read('src/composer.lock'), 'local');
    assert.equal(f.read('src/app/etc/env.php'), 'local');
    assert.equal(f.read('.runtime/markshust/env.php'), ''); // Private mount for an older workspace.
    f.write('.runtime/markshust/env.php', 'separate runtime settings');
    assert.equal(f.install(['--debug']).status, 29);
    assert.equal(f.read('.runtime/markshust/env.php'), 'separate runtime settings');
    assert.equal(f.read('.runtime/markshust/database'), schema + '\n');
    assert.equal(f.run('bin/expose-tools').status, 0);
    const query = f.run('bin/mysql', ['-e', 'SELECT DATABASE()']);
    assert.equal(query.status, 0, query.stderr);
    const call = JSON.parse(f.read('calls.jsonl').trim().split('\n').at(-1));
    assert.equal(call.project, 'copy');
    assert.ok(call.args.some(arg => arg.endsWith('/docker/markshust.yaml')));
    assert.deepEqual(call.args.slice(-3), [schema, '-e', 'SELECT DATABASE()']);
    assert.ok(call.args.includes('-T'));
    f.write('.runtime/markshust/database', 'magento\n');
    assert.equal(f.run('bin/mysql').status, 1);
    assert.equal(f.install().status, 1);
});

test('Compose dry runs check ownership without reserving a database volume', t => {
    const f = workspace(t);
    for (const args of [['--dry-run', 'up', '-d', 'db'], ['--profile', 'test', '--dry-run=true', 'create', 'db'],
        ['run', '--rm', '-e', 'TEST=1', '--dry-run', 'runner', 'node'], ['up', '-d', 'db', '--dry-run'],
        ['up', '-w', '--dry-run', 'db'], ['run', '-w', '/workspace', '--dry-run', 'runner', 'node']]) {
        const result = f.run('bin/application-compose', args);
        assert.equal(result.status, 0, result.stderr);
        assert.ok(!fs.existsSync(path.join(f.root, 'created-volume')), args.join(' '));
        const call = JSON.parse(f.read('calls.jsonl').trim().split('\n').at(-1));
        assert.deepEqual(call.args.slice(-args.length), args);
    }
    const conflict = f.run('bin/application-compose', ['--dry-run', 'up', 'db'],
        {TEST_EXISTING_VOLUME: '1', TEST_VOLUME_OWNER: workspace(t).root});
    assert.equal(conflict.status, 1);
    assert.match(conflict.stderr, /another checkout/);
});

test('Compose help for volume-creating commands leaves the project unclaimed', t => {
    for (const command of ['up', 'run', 'create']) {
        const f = workspace(t);
        const bundled = {up: '-wh', run: '-dh', create: '-yh'};
        for (const flag of ['--help', '-h', '--help=true', bundled[command]]) {
            const result = f.run('bin/application-compose', [command, flag]);
            assert.equal(result.status, 0, result.stderr);
            assert.ok(!fs.existsSync(path.join(f.root, 'created-volume')), command + ' ' + flag);
            const call = JSON.parse(f.read('calls.jsonl').trim().split('\n').at(-1));
            assert.deepEqual(call.args.slice(-2), [command, flag]);
        }
    }
});

test('disabled flags, option values and service arguments still reserve the database volume', t => {
    for (const args of [['--dry-run=false', 'up', 'db'], ['--dry-run', 'create', '--dry-run=false', 'db'],
        ['run', '--rm', 'runner', 'npm', 'install', '--dry-run'], ['run', '-e', '--dry-run', 'runner', 'node'],
        ['up', '--help=false', 'db'], ['create', '--help', '--help=false', 'db'],
        ['run', '-w', '--help', 'runner', 'node'], ['run', '-wh', 'runner', 'node'],
        ['run', '-w', '/workspace', 'runner', 'node', '--help']]) {
        const f = workspace(t);
        const result = f.run('bin/application-compose', args);
        assert.equal(result.status, 0, result.stderr);
        assert.equal(f.read('created-volume'), 'magelens_dbdata');
    }
});

test('detached database volumes and competing first installs require ownership', t => {
    const f = workspace(t);
    const other = workspace(t);
    for (const owner of ['', other.root]) {
        const env = {TEST_EXISTING_VOLUME: '1', TEST_VOLUME_OWNER: owner};
        const result = f.install([], env);
        assert.equal(result.status, 1, result.stderr);
        assert.match(result.stderr, /Database volume magelens_dbdata/);
        assert.ok(!fs.existsSync(path.join(f.root, '.env')));
        assert.equal(f.run('bin/application-compose', ['down', '--volumes'], env).status, 1);
    }
    const race = f.run('bin/application-compose', ['up', 'db'], {TEST_VOLUME_OWNER: other.root});
    assert.equal(race.status, 1, race.stderr);
    assert.match(race.stderr, /another checkout/);
    assert.ok(!fs.existsSync(path.join(f.root, 'calls.jsonl')));
});

test('stopped-service discovery verifies the database owner without claiming an empty project', t => {
    for (const runner of ['cypress', 'playwright']) {
        const f = workspace(t, 'COMPOSE_PROJECT_NAME=client-shop\n');
        f.write('.runtime/installed', '11\n');
        f.write('.runtime/install-profile', `luma ${runner} mageos 8.5 fast\n`);
        f.write('.runtime/coverage-profile', `1 application ${runner} managed\n${fs.realpathSync(f.root)}\n`);
        const args = ['--start', '--refresh-cache', '--refresh-assets', '--restart-php', '--update-readme'];
        const result = f.run('bin/run-coverage', args, {TEST_DOCKER_EXIT: '3'});
        assert.equal(result.status, 3, result.stderr);
        const calls = f.read('calls.jsonl').trim().split('\n').map(JSON.parse);
        assert.equal(calls.length, 1);
        assert.match(calls[0].args.join(' '), /run --rm --no-deps -T runner node bin\/project.cjs/);
        assert.ok(!fs.existsSync(path.join(f.root, 'created-volume')));
        const foreign = f.run('bin/run-coverage', args, {TEST_EXISTING_VOLUME: '1', TEST_VOLUME_OWNER: '/other'});
        assert.equal(foreign.status, 1);
        assert.match(foreign.stderr, /another checkout/);
        assert.equal(f.read('calls.jsonl').trim().split('\n').length, 1);
    }
});
