// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {readJson: read} = require('@magelens/core/shared-coverage/v1/data');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const {digest} = require('@magelens/core/istanbul-coverage/v1/artifacts');
const path = require('node:path');

function verifyInstalledDependencies(directory) {
    const manifest = read(path.join(directory, 'package.json'));
    const {packages} = read(path.join(directory, 'package-lock.json'));
    for (const [name, pin] of Object.entries(manifest.devDependencies)) {
        const packagePath = `node_modules/${name}`;
        const locked = packages[packagePath];
        assert.ok(locked?.version, `Missing locked version: ${name}`);
        assert.equal(packages[''].devDependencies[name], pin, `Locked dependency pin differs: ${name}`);
        const tarball = pin.startsWith('file:') || pin.startsWith('https://');
        const alias = pin.startsWith('npm:');
        const lockedPin = alias ? 'npm:' + locked.name + '@' + locked.version : tarball ? locked.resolved : locked.version;
        const runner = ['cypress', '@cypress/code-coverage', '@playwright/test'].includes(name);
        if (runner) assert.equal(pin, '*', 'Core must select ' + name);
        const expected = runner ? packages['node_modules/@magelens/core'].peerDependencies[name] : pin;
        assert.equal(lockedPin, expected, `Locked dependency differs: ${name}`);
        const installed = read(path.join(directory, packagePath, 'package.json'));
        if (alias) assert.equal(installed.name, locked.name, `Installed package name differs: ${name}`);
        assert.equal(installed.version, locked.version, `Installed version differs: ${name}`);
    }
}

function verifyE2e() {
    verifyInstalledDependencies('.');
    const run = read('coverage/run.json');
    const tests = read(`coverage/${run.runner || 'cypress'}-results.json`);
    const summary = read('coverage/summary.json');
    assert.equal(tests.run, run.id);
    assert.equal(summary.run, run.id);
    assert.ok(tests.totalTests > 0);
    assert.equal(tests.totalPassed, tests.totalTests);
    for (const key of ['totalFailed', 'totalPending', 'totalSkipped']) assert.equal(tests[key], 0);
    for (const file of ['coverage/index.html', ...['php', 'js', 'templates', 'xml'].map(type => `coverage/${type}/index.html`)]) {
        assert.match(fs.readFileSync(file, 'utf8'), /<html/i, `Missing HTML report: ${file}`);
    }
    for (const file of ['coverage/.active-run', '.runtime/hooks-active', '.runtime/workflow.lock', 'src/var/blog-coverage-fixtures.json']) {
        assert.equal(fs.existsSync(file), false, `Run cleanup left ${file}`);
    }
    // Composer's source inventory predates test patches. Check that the run restored
    // both the active session workaround and the retired Admin form target exactly.
    const inventory = read('src/.magelens-source.json');
    const vendor = inventory.platform === 'mageos' ? 'mage-os' : 'magento';
    for (const file of [`vendor/${vendor}/framework/Session/SessionManager.php`, 'lib/web/mage/adminhtml/form.js']) {
        const fingerprint = 'file:' + digest(fs.readFileSync(`src/${file}`));
        assert.equal(fingerprint, inventory.files[file], `Patch cleanup changed ${file}`);
    }
    console.log(`Verified fresh reports for run ${run.id}, ${tests.totalPassed}/${tests.totalTests} tests, and complete cleanup.`);
}

if (require.main === module) verifyE2e();
module.exports = {verifyInstalledDependencies};
