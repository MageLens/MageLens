// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {projectFile} = require('../project-path.cjs');
const {samples} = require(projectFile('docker/demo.lock.json'));

function verifySampleRelease({repository, tag, commit}, run = execFileSync) {
    assert.equal(repository, 'MageLens/SampleTests');
    assert.match(tag, /^v?\d+\.\d+\.\d+$/);
    assert.match(commit, /^[a-f0-9]{40}$/);

    const release = JSON.parse(run('gh', ['release', 'view', tag, '--repo', repository,
        '--json', 'tagName,isDraft,publishedAt'], {encoding: 'utf8'}));
    assert.ok(release.tagName === tag && release.isDraft === false && release.publishedAt,
        `Publish ${repository} ${tag} before qualifying this demo.`);

    const ref = `refs/tags/${tag}`;
    const peeledRef = `${ref}^{}`;
    const listing = run('git', ['ls-remote', '--exit-code', '--tags', `https://github.com/${repository}.git`,
        ref, peeledRef], {encoding: 'utf8'});
    const refs = new Map(listing.trim().split('\n').map(line => {
        const [sha, name] = line.split('\t');
        return [name, sha];
    }));
    const resolved = refs.get(peeledRef) ?? refs.get(ref);
    assert.ok(resolved === commit, `${repository} ${tag} resolves to ${resolved ?? 'no commit'}, expected ${commit}.`);
}

if (require.main === module) {
    try {
        verifySampleRelease(samples);
        console.log(`Verified published ${samples.repository} ${samples.tag} at ${samples.commit}.`);
    } catch (error) {
        console.error(`Cannot verify published ${samples.repository} ${samples.tag}: ${error.message}`);
        process.exitCode = 1;
    }
}

module.exports = {verifySampleRelease};
