// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {projectFile} = require('./project-path.cjs');

test('shard checks report every original failure before opening absent exports and leave good shards intact', t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'magelens-shards-'));
    t.after(() => fs.rmSync(root, {recursive: true, force: true}));
    // Run the documented host command in a standalone copy without node_modules.
    const project = path.join(root, 'reporting project');
    fs.mkdirSync(path.join(project, 'bin'), {recursive: true});
    for (const file of ['dependencies.yaml', 'bin/dependencies', 'bin/check-coverage-inputs',
        'bin/check-coverage-inputs.cjs', 'bin/test-attempts.cjs', 'bin/javascript-attempts.cjs']) {
        fs.copyFileSync(projectFile(file), path.join(project, file));
    }
    const check = (...args) => spawnSync(path.join(project, 'bin/check-coverage-inputs'), args,
        {cwd: root, encoding: 'utf8'});
    const write = (file, value) => fs.writeFileSync(path.join(root, file), JSON.stringify(value));
    const sources = {'src/app/code/Acme/Blog/etc/config.xml': 'a'.repeat(64)};
    const deploymentId = 'b'.repeat(64);
    function shard(name, id, incomplete) {
        fs.mkdirSync(path.join(root, name, 'php'), {recursive: true});
        write(name + '/run.json', {id, sources, incomplete});
        if (incomplete) return;
        write(name + '/summary.json', {run: id});
        write(name + '/php/coverage-summary.json', {run: id, deploymentId});
    }
    const first = '1'.repeat(32), second = '2'.repeat(32);
    shard('guest', first);
    shard('cart', second);
    shard('settings', '3'.repeat(32), {xml: 'XML configuration, scope or provenance changed during collection: database override added default/0 blog/display/title.'});
    shard('admin', '4'.repeat(32), {php: 'Deployment changed during the suite: app/etc/env.php.'});
    shard('theme', '5'.repeat(32), {phpCollection: 'Missing or failed PHP collection. 1 failed request records: Native PCOV export failed',
        xmlCollection: 'Failed XML collection. 1 failed request records: Configuration changed during collection'});
    const result = check('guest', 'settings', 'admin', 'cart', 'theme');
    assert.equal(result.status, 1);
    assert.match(result.stderr, /settings: Incomplete coverage: .*database override added default\/0 blog\/display\/title/);
    assert.match(result.stderr, /admin: Incomplete coverage: .*app\/etc\/env\.php/);
    assert.match(result.stderr, /theme: Incomplete coverage: .*Native PCOV export failed.*Configuration changed during collection/);
    assert.doesNotMatch(result.stderr, /ENOENT|missing|summary\.json|guest:|cart:/);
    assert.equal(check('guest', 'cart').status, 0);
    assert.match(check('guest', 'guest').stderr, /duplicate/);
    assert.match(check('guest', 'absent').stderr, /missing or invalid run.json/);
    write('cart/run.json', {id: second, sources: {...sources, 'src/extra.php': 'c'.repeat(64)}});
    assert.match(check('guest', 'cart').stderr, /Incompatible source/);
    shard('cart', second);
    write('cart/php/coverage-summary.json', {run: second, deploymentId: 'd'.repeat(64)});
    assert.match(check('guest', 'cart').stderr, /Incompatible source or deployment/);
    write('cart/php/coverage-summary.json', {run: first, deploymentId});
    assert.match(check('guest', 'cart').stderr, /stale/);
});

test('browser UI scope reads fresh Core evidence and rejects another run before matching effects', t => {
    const file = projectFile('bin/xml-ui-browser-scope.cjs');
    const data = require('node:module').createRequire(file)('@magelens/core/shared-coverage/v1/data');
    const reads = t.mock.method(data, 'readJson');
    const {loadUiBrowserScope} = require(file);
    const cwd = process.cwd();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'magelens-ui-scope-'));
    t.after(() => { process.chdir(cwd); fs.rmSync(root, {recursive: true, force: true}); });
    process.chdir(root);
    fs.mkdirSync('coverage');
    const manifest = 'coverage/xml-manifest.json';
    const entry = {family: 'ui-component', supported: true, path: 'form', effects: ['ui-rendered', 'layout']};
    fs.writeFileSync(manifest, JSON.stringify({run: 'one', files: [{declarations: [entry]}]}));
    assert.deepEqual(loadUiBrowserScope('one'), {form: ['ui-rendered']});
    fs.writeFileSync(manifest, JSON.stringify({run: 'two'}));
    assert.throws(() => loadUiBrowserScope('one'), /Stale XML browser source inventory/);
    assert.deepEqual(reads.mock.calls.map(call => call.arguments[0]), [manifest, manifest]);
});
