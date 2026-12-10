// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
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
