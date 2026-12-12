// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {createHash} = require('node:crypto');
const {projectFile} = require('../project-path.cjs');
const {
    imageRegistry, kinds, manifestFilename, packageFor, platforms, releaseTagPattern, repository, validateManifest
} = require(projectFile('bin/image-inputs.cjs'));

const repo = `repos/${repository}`;
const releases = `${repo}/releases`;
const shaPattern = /^[0-9a-f]{40}$/;
const manifestChecksumPattern = /^[0-9a-f]{64}$/i;
const api = (args, raw = false) => {
    const response = execFileSync('gh', ['api', ...args]);
    return raw ? response : JSON.parse(response);
};
const inspect = image => JSON.parse(execFileSync('skopeo', ['inspect', '--no-creds', '--no-tags', `docker://${image}`], {encoding: 'utf8'}));

function optional(get, args) {
    try {
        return get(args);
    } catch (error) {
        if (/\bHTTP 404\b/.test(String(error.stderr))) return null;
        throw error;
    }
}

function tagCommit(tag, get) {
    let target = optional(get, [`${repo}/git/ref/tags/${tag}`])?.object;
    if (!target) return null;
    // The publisher creates lightweight tags, but can reuse an existing annotated tag.
    for (let depth = 0; depth < 8 && target.type === 'tag'; depth++) {
        assert.match(target.sha, shaPattern);
        target = get([`${repo}/git/tags/${target.sha}`]).object;
    }
    assert.equal(target.type, 'commit', 'Release tag must resolve to a commit');
    assert.match(target.sha, shaPattern);
    return target.sha;
}

function publicationStatus(tag, sha, get = api) {
    assert.match(tag, releaseTagPattern, 'Invalid release tag');
    assert.match(sha, shaPattern, 'Invalid release commit');
    const release = optional(get, [`${releases}/tags/${tag}`])
        || get(['--paginate', '--slurp', `${releases}?per_page=100`]).flat().find(item => item.tag_name === tag);
    const commit = tagCommit(tag, get);
    if (release || commit) assert.equal(commit, sha, 'Release tag points to a different commit');
    if (!release) return commit ? 'tagged' : 'new';
    return release.draft ? 'draft' : 'published';
}

function promote(tag, manifestChecksum, get = api, probe = inspect) {
    assert.match(tag, releaseTagPattern, 'Invalid release tag');
    assert.match(manifestChecksum, manifestChecksumPattern, 'Provide the SHA-256 checksum recorded during prerelease verification');
    const release = get([`${releases}/tags/${tag}`]);
    assert.equal(release.tag_name, tag, 'Release tag mismatch');
    assert.equal(release.draft, false, 'Publish the prerelease before promotion');
    if (release.prerelease === false) return false;
    assert.equal(release.prerelease, true);

    const assets = release.assets.filter(asset => asset.name === manifestFilename);
    assert.equal(assets.length, 1, `Expected one ${manifestFilename} release asset`);
    const [asset] = assets;
    assert.ok(Number.isSafeInteger(asset.id) && asset.id > 0, 'Invalid release asset ID');
    const bytes = get(['-H', 'Accept: application/octet-stream', `${releases}/assets/${asset.id}`], true);
    const checksum = createHash('sha256').update(bytes).digest('hex');
    assert.equal(checksum, manifestChecksum.toLowerCase(), 'images.json checksum differs from the verified prerelease');
    const manifest = validateManifest(JSON.parse(bytes));
    assert.equal(`v${manifest.version}`, tag, 'Release manifest version mismatch');
    assert.ok(manifest.phpVariants === true && manifest.platforms && !manifest.expired, 'Expected a complete native image manifest');
    assert.match(manifest.releaseCommit, shaPattern, 'Release manifest lacks the qualified commit');
    assert.equal(tagCommit(tag, get), manifest.releaseCommit, 'Release tag does not match the qualified commit');

    const expectedKinds = [...kinds].sort();
    assert.deepEqual(Object.keys(manifest.images).sort(), expectedKinds, 'Unexpected images in the manifest');
    for (const platform of platforms) {
        const images = manifest.platforms[platform];
        assert.deepEqual(Object.keys(images).sort(), expectedKinds, `Unexpected images for ${platform}`);
        for (const kind of kinds) {
            const {digest, inputs} = images[kind];
            const reference = `${imageRegistry}/${packageFor(kind)}@${digest}`;
            const image = probe(reference);
            assert.equal(image.Digest, digest, `Digest mismatch for ${reference}`);
            assert.equal(`${image.Os}/${image.Architecture}`, platform, `Wrong image platform for ${reference}`);
            assert.equal(image.Labels?.['org.magelens.inputs'], inputs, `Image provenance mismatch for ${reference}`);
        }
    }

    const current = get([`${releases}/tags/${tag}`]);
    assert.equal(current.id, release.id, 'Release changed during verification');
    assert.ok(current.prerelease && !current.draft, 'Release state changed during verification');
    const currentAssetIds = current.assets.filter(item => item.name === manifestFilename).map(item => item.id);
    assert.deepEqual(currentAssetIds, [asset.id], 'Release manifest changed during verification');
    assert.equal(tagCommit(tag, get), manifest.releaseCommit, 'Release tag changed during verification');
    assert.ok(Number.isSafeInteger(release.id) && release.id > 0, 'Invalid release ID');
    get(['--method', 'PATCH', '-F', 'prerelease=false', '-f', 'make_latest=true', `${releases}/${release.id}`]);
    return true;
}

module.exports = {publicationStatus, promote};

if (require.main === module) {
    assert.equal(process.env.GITHUB_REPOSITORY, repository);
    assert.equal(process.env.GITHUB_EVENT_NAME, 'workflow_dispatch');
    assert.equal(process.env.GITHUB_REF, 'refs/heads/main');
    const [command, tag, verification] = process.argv.slice(2);
    if (command === 'status') console.log(publicationStatus(tag, verification));
    else if (command === 'promote') console.log(promote(tag, verification) ? `Promoted ${tag} to stable.` : `${tag} is already stable.`);
    else throw new Error('Unknown release command');
}
