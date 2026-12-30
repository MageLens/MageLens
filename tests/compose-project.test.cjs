// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {projectFile} = require('./project-path.cjs');
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {projectContract, volumeContract, defaultProject} = require('@magelens/core/compose-project/v1/contract');
const {workspace, exposeTools} = require('./compose-workspace.cjs');

projectContract(workspace, {
    defaultName: 'magelens', missingValue: '--mageos', invalidName: /project name|--project-name requires/,
    legacy: {'.runtime/installed': '3\n', '.runtime/install-profile': 'luma cypress magento\n'},
    help: [/environment > saved .env > magelens/, /Default: Mage-OS, Luma and Cypress/,
        /--magento selects Magento Open Source, which requires Magento Marketplace keys/],
    setupServices: exposeTools, extraCommands: [['bin/stop', []]],
    probe: 'bin/project.cjs', refresh: ['--update-readme']
});
defaultProject(workspace, 'magelens');
volumeContract(workspace, 'magelens');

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
