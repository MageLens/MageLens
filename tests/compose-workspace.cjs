// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {root} = require('./project-path.cjs');
const {createWorkspace, installedProject} = require('@magelens/core/compose-project/v1/contract');

// Stop before the network fetch. Exercise the real PHP platform detector
// with its container paths mapped to the fixture checkout.
function dockerRun(args) {
    if (!args.includes('/sync-source.php')) return;
    const result = require('node:child_process').spawnSync('php', ['docker/php/sync-source.php', args.at(-2), 'src'], {stdio: 'inherit'});
    if (result.error) throw result.error;
    process.exit(result.status);
}

function exposeTools(f) {
    const upstream = '.runtime/docker-magento/compose';
    for (const child of ['bin', 'lib', 'env']) fs.mkdirSync(path.join(f.root, upstream, child), {recursive: true});
    f.write(upstream + '/bin/status', '#!/bin/sh\n');
    f.write(upstream + '/bin/stop', '#!/bin/sh\nexec bin/docker-compose stop "$@"\n');
    f.write(upstream + '/env/local.env', 'TEST=1\n');
    const result = f.run('bin/expose-tools');
    assert.equal(result.status, 0, result.stderr);
}

const workspace = createWorkspace({
    source: root, adapter: __filename, runnerVariable: 'MAGELENS_RUNNER',
    files: ['docker/php/sync-source.php', 'bin/expose-tools', 'bin/coverage-cleanup'],
    commands: {git: '#!/bin/sh\nexit 29\n'},
    configure(f) {
        f.installed = (runner = 'cypress', probe = false) => {
            installedProject(f, '11', runner, !probe);
            f.write('.runtime/install-profile', probe ? `luma ${runner} mageos 8.5 fast\n` : `luma ${runner} magento\n`);
        };
    }
});

module.exports = {workspace, dockerRun, exposeTools};
