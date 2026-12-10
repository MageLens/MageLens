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
