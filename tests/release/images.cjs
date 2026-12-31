// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {projectFile} = require('../project-path.cjs');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {kinds, inputs, validateManifest, platforms, expirationProtocol} = require(projectFile('bin/image-inputs.cjs'));
const write = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
function manifest(directory, root = projectFile(), env = process.env) {
    const {readJson: read} = require('@magelens/core/shared-coverage/v1/data');
    const entries = Object.fromEntries(platforms.map(platform => [platform, Object.fromEntries(kinds.map(kind => {
        const entry = read(path.join(directory, `${platform.split('/')[1]}/${kind}.json`));
        assert.equal(entry.kind, kind);
        assert.equal(entry.platform, platform, 'Wrong image platform');
        assert.equal(entry.sha, env.RELEASE_SHA, 'Wrong release commit');
        assert.equal(entry.run, env.GITHUB_RUN_ID, 'Wrong release run');
        assert.equal(entry.attempt, env.GITHUB_RUN_ATTEMPT, 'Wrong release attempt');
        assert.equal(entry.inputs, inputs(root, kind), 'Stale image inputs');
        return [kind, {inputs: entry.inputs, digest: entry.digest}];
    }))]));
    return validateManifest({schema: 1, phpVariants: true, expirationProtocol, releaseCommit: env.RELEASE_SHA, platform: 'linux/amd64', images: entries['linux/amd64'], version: read(path.join(root, 'package.json')).version, platforms: entries});
}
module.exports = {manifest};
if (require.main === module) {
    const [action, ...args] = process.argv.slice(2);
    if (action === 'record') {
        const [kind, fingerprint, digest, file] = args;
        write(file, {kind, platform: process.env.MAGELENS_IMAGE_PLATFORM, inputs: fingerprint, digest, sha: process.env.RELEASE_SHA, run: process.env.GITHUB_RUN_ID, attempt: process.env.GITHUB_RUN_ATTEMPT});
    } else if (action === 'manifest') write(args[1], manifest(args[0], args[2]));
    else throw new Error('Unknown image manifest command');
}
