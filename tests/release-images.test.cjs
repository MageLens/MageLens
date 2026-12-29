// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {projectFile} = require('./project-path.cjs');
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {execFileSync, spawnSync} = require('node:child_process');
const {createHash} = require('node:crypto');
const {packages: kinds, kinds: variants, imageRegistry, packageFor, inputs, platforms, resolve, repository, repositoryUrl, manifestFilename, expirationProtocol} = require(projectFile('bin/image-inputs.cjs'));
const {manifest} = require('./release/images.cjs');
const {promote, publicationStatus} = require('./release/promotion.cjs');
const {obsoleteVersions, prune, RETIREMENT_GRACE_PERIOD_MS} = require('./release/prune-images.cjs');
const {
    digest, root, now, oldImage, dayMs, releasesEndpoint, packagesEndpoint,
    packageKind, published, retentionFixture, mockApi
} = require('./release/image-fixtures.cjs');
const expirationApiErrorPattern = /failed \(HTTP (403|503)\)/;
const expirationVerificationErrorPattern = /Expiration|Expired/;
const deleteRequests = calls => calls.filter(args => args.includes('DELETE'));
const mutations = calls => calls.filter(args => args.some(arg => ['DELETE', 'POST', 'PATCH'].includes(arg)));

function assertDeletions(calls, ids, packages = kinds) {
    const actual = deleteRequests(calls).map(args => args.at(-1)).sort();
    const expected = packages.flatMap(kind => ids.map(id => `${packagesEndpoint}/${kind}/versions/${id}`)).sort();
    assert.deepEqual(actual, expected);
}

test('the shared Warden and DDEV runner resolves the release before using cached images', t => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'magelens-adapter-runner-'));
    t.after(() => fs.rmSync(workspace, {recursive: true, force: true}));
    const bin = path.join(workspace, 'bin');
    const trace = path.join(workspace, 'trace');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'docker'), `#!${process.execPath}
const args = process.argv.slice(2);
const log = (...fields) => require('node:fs').appendFileSync(process.env.TRACE, fields.join(' ') + '\\n');
const [command, subcommand] = args;
const image = args.at(-1);
if (command === 'version') console.log('linux/arm64');
else if (command === 'run' && args.includes('inputs')) {
    log('inputs', image);
    console.log('fingerprint');
} else if (command === 'run' && args.includes('-e')) {
    log('resolve', ...args.slice(args.indexOf('-e') + 2));
    if (process.env.LOOKUP_FAILED) {
        console.error('manifest lookup failed');
        process.exit(1);
    }
    console.log(process.env.PUBLISHED);
} else if (command === 'image' && subcommand === 'inspect') {
    if (args.includes('--format')) {
        log('verify', image);
        console.log(process.env.IMAGE_LABEL);
    } else {
        log('inspect', image);
        process.exit(image === process.env.CACHED ? 0 : 1);
    }
} else if (command === 'pull') log('pull', image);
else process.exit(2);
`, {mode: 0o755});
    fs.writeFileSync(path.join(bin, 'build-browser-image'),
        '#!/bin/sh\nprintf "build %s %s\\n" "$@" >> "$TRACE"\n', {mode: 0o755});
    const localImage = 'magelens-warden-runner:fingerprint';
    const run = (published, cached, options = {}) => {
        fs.writeFileSync(trace, '');
        const result = spawnSync('bash', ['-euc',
            'fail() { printf "%s\\n" "$*" >&2; exit 1; }; source "$2"; core_store_options usage /shop; export MAGELENS_STORE_RUNNER=${MAGELENS_STORE_RUNNER-"$CORE_RUNNER"}; source "$1"; printf "%s\\n" "$runner_image"', 'bash',
            projectFile('docker/warden/runner-image'), require.resolve('@magelens/core/coverage-command/v1/command.sh')], {encoding: 'utf8', env: {
            ...process.env, PATH: bin + path.delimiter + process.env.PATH, TRACE: trace, ROOT: workspace,
            LOCAL_UID: '1000', LOCAL_GID: '1000', PLAYWRIGHT_RUNNER_IMAGE: 'tooling', MAGELENS_RUNNER: 'cypress',
            PUBLISHED: published, CACHED: cached, LOOKUP_FAILED: '', IMAGE_LABEL: 'fingerprint', ...options
        }});
        return {...result, calls: fs.readFileSync(trace, 'utf8').trim().split('\n')};
    };
    // Use Core’s store default when the launcher has no override. The unrelated application runner must not select the image.
    for (const [selected, runner] of [[undefined, 'playwright'], ['playwright', 'playwright'], ['cypress', 'cypress']]) {
        const publishedImage = `${imageRegistry}/runner-${runner}@${digest('a')}`;
        const selection = selected ? {MAGELENS_STORE_RUNNER: selected} : {};
        for (const [published, cached, image, action] of [
            [publishedImage, localImage, publishedImage, `pull ${publishedImage}`],
            [publishedImage, publishedImage, publishedImage, null],
            ['', localImage, localImage, null],
            ['', '', localImage, `build ${runner} ${localImage}`]
        ]) {
            const result = run(published, cached, selection);
            assert.equal(result.status, 0, result.stderr);
            assert.equal(result.stdout.trim(), image);
            assert.deepEqual(result.calls, [`inputs runner-${runner}`, `resolve linux/arm64 ${runner}`, `inspect ${image}`,
                ...(action ? [action] : []), `verify ${image}`]);
        }
    }
    const publishedImage = `${imageRegistry}/runner-playwright@${digest('a')}`;
    const failed = run(publishedImage, localImage, {LOOKUP_FAILED: '1'});
    assert.equal(failed.status, 1, failed.stderr);
    assert.match(failed.stderr, /manifest lookup failed/);
    assert.deepEqual(failed.calls, ['inputs runner-playwright', 'resolve linux/arm64 playwright']);
    const wrongLabel = run(publishedImage, publishedImage, {IMAGE_LABEL: 'wrong'});
    assert.equal(wrongLabel.status, 1, wrongLabel.stderr);
    assert.match(wrongLabel.stderr, /fingerprint differs/);
    const unknown = run(publishedImage, publishedImage, {MAGELENS_STORE_RUNNER: 'webdriver'});
    assert.equal(unknown.status, 1);
    assert.match(unknown.stderr, /Unknown browser runner: webdriver/);
    assert.equal(fs.readFileSync(trace, 'utf8'), '');
});

test('retention keeps the published digest even when a newer failed candidate exists', () => {
    assert.deepEqual(obsoleteVersions([oldImage(1, digest('0')), oldImage(2, digest('a')), oldImage(3, digest('b'))], digest('a'), digest('a'), {now}), [1, 3]);
    assert.throws(() => obsoleteVersions([{id: 1, name: digest('b')}], digest('a')), /Published image missing/);
    assert.throws(() => obsoleteVersions([{id: '../wrong', name: digest('a')}], digest('a')), /Invalid/);
});

test('all PHP image builders forward the Core pins consumed by the archive downloader', () => {
    const read = file => fs.readFileSync(projectFile(file), 'utf8');
    const pins = new Set(read('docker/php/fetch-php-coverage.sh').match(/CORE_[A-Z0-9_]+/g));
    assert.ok(pins.has('CORE_SHA512') && pins.size > 1);
    const release = fs.readFileSync(path.join(__dirname, 'release/build-images.sh'), 'utf8');
    for (const pin of pins) {
        for (const file of ['docker/php/Dockerfile', 'docker/warden/Dockerfile'])
            assert.match(read(file), new RegExp('^ARG ' + pin + '$', 'm'), file);
        for (const source of [release, read('bin/warden-coverage')])
            assert.match(source, new RegExp('--build-arg ' + pin + '\\b'));
        assert.ok(read('compose.yaml').includes(pin + ': ${' + pin + ':?'));
        assert.match(read('bin/ddev-coverage'), new RegExp('for key in [^\\n]*\\b' + pin + '\\b'));
    }
});

test('image builder keeps publication restricted to the configured repository and manual workflow', t => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'magelens-publish-guard-'));
    t.after(() => fs.rmSync(directory, {recursive: true, force: true}));
    for (const file of ['dependencies.yaml', 'bin/common', 'bin/dependencies', 'bin/image-inputs.cjs', 'tests/release/build-images.sh', 'tests/common.sh']) {
        const destination = path.join(directory, file);
        fs.mkdirSync(path.dirname(destination), {recursive: true});
        fs.copyFileSync(file.startsWith('tests/') ? path.join(__dirname, '..', file) : path.join(root, file), destination);
    }
    const commands = path.join(directory, 'commands');
    const log = path.join(directory, 'docker-called');
    fs.mkdirSync(commands);
    // Stop at the first Docker call; this test cannot build or publish images.
    fs.writeFileSync(path.join(commands, 'docker'), '#!/bin/sh\ntouch "$MOCK_DOCKER_LOG"\nexit 77\n', {mode: 0o755});
    const cases = [
        {mode: 'publish', repo: 'Other/Project', event: 'workflow_dispatch', allowed: false},
        {mode: 'publish', repo: repository, event: 'pull_request', allowed: false},
        {mode: 'invalid', repo: repository, event: 'workflow_dispatch', allowed: false},
        {mode: 'publish', repo: repository, event: 'workflow_dispatch', allowed: true},
        {mode: 'test', repo: 'Other/Project', event: 'pull_request', allowed: true}
    ];
    for (const {mode, repo, event, allowed} of cases) {
        fs.rmSync(log, {force: true});
        const result = spawnSync('bash', ['tests/release/build-images.sh', mode], {
            cwd: directory, encoding: 'utf8', env: {
                ...process.env, PATH: `${commands}:${process.env.PATH}`, MOCK_DOCKER_LOG: log,
                GITHUB_REPOSITORY: repo, GITHUB_EVENT_NAME: event
            }
        });
        assert.equal(result.status, allowed ? 77 : 1, result.stderr);
        assert.equal(fs.existsSync(log), allowed, 'Rejected publication must stop before Docker');
    }
});
test('cleanup paginates all three allowlisted packages and deletes only obsolete versions', () => {
    const {calls, execute} = mockApi();
    prune(execute, {now});
    assertDeletions(calls, [2, 3]);
    assert.equal(calls.filter(args => args.includes('--paginate')).length, 4);
});
for (const failure of ['networkFailure', 'otherRepository', 'missingLatest']) {
    test(`cleanup refuses all deletion after ${failure}`, () => {
        const {calls, execute} = mockApi({[failure]: true});
        assert.throws(() => prune(execute, {now}));
        assert.equal(deleteRequests(calls).length, 0);
    });
}
test('first image publication retains only one candidate per package for public visibility setup', () => {
    const {calls, execute} = mockApi({noManifest: true});
    prune(execute, {now});
    assertDeletions(calls, [1, 2]);
});
test('cleanup retains historical release images across versions while deleting failed candidates', () => {
    const historicalReleases = [{tag_name: 'v1.9.2', assets: [{id: 124, name: manifestFilename}]}];
    const historicalManifest = {schema: 1, platform: 'linux/amd64', version: '1.9.2',
        images: Object.fromEntries(kinds.map(kind => [kind, {inputs: inputs(root, kind), digest: digest('b')}]))};
    const {calls, execute} = mockApi({historicalReleases, assets: {124: historicalManifest}});
    prune(execute, {now});
    assertDeletions(calls, [3]);
});
test('cleanup allows only the exact historical images known to have been purged', () => {
    const historicalReleases = [{tag_name: 'v1.9.2', assets: [{id: 124, name: manifestFilename}]}];
    const missing = require('./release/legacy-missing-images.json')['1.9.2']['linux/amd64'];
    const historicalManifest = {schema: 1, platform: 'linux/amd64', version: '1.9.2',
        images: Object.fromEntries(kinds.map(kind => [kind, {inputs: inputs(root, kind), digest: missing[kind]}]))};
    const {calls, execute} = mockApi({historicalReleases, assets: {124: historicalManifest}});
    prune(execute, {now});
    assertDeletions(calls, [2, 3]);
    for (const kind of kinds) {
        const changed = structuredClone(historicalManifest);
        changed.images[kind].digest = digest('9');
        const api = mockApi({historicalReleases, assets: {124: changed}});
        assert.throws(() => prune(api.execute, {now}), /Published image missing/);
        assert.equal(deleteRequests(api.calls).length, 0);
    }
});
test('release manifest accepts only both PHP variants and both runner images on each architecture from the current commit, run and attempt', t => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'magelens-release-manifest-'));
    t.after(() => fs.rmSync(directory, {recursive: true, force: true}));
    const env = {RELEASE_SHA: 'candidate', GITHUB_RUN_ID: '123', GITHUB_RUN_ATTEMPT: '2'};
    const images = {...published.images, 'php-8.5': {inputs: inputs(root, 'php-8.5'), digest: digest('b')}};
    for (const platform of platforms) {
        fs.mkdirSync(path.join(directory, platform.split('/')[1]));
        for (const kind of variants) fs.writeFileSync(path.join(directory, platform.split('/')[1], `${kind}.json`), JSON.stringify({kind, platform, ...images[kind], sha: 'candidate', run: '123', attempt: '2'}));
    }
    assert.deepEqual(manifest(directory, root, env), {schema: 1, phpVariants: true, expirationProtocol, releaseCommit: env.RELEASE_SHA, platform: 'linux/amd64', images, version: published.version,
        platforms: Object.fromEntries(platforms.map(platform => [platform, images]))});
    const arm = path.join(directory, 'arm64/php-8.5.json');
    const original = fs.readFileSync(arm);
    for (const [key, value] of Object.entries({platform: 'linux/amd64', inputs: '0'.repeat(64), digest: 'latest', run: 'old', attempt: 'old', sha: 'old'})) {
        fs.writeFileSync(arm, JSON.stringify({...JSON.parse(original), [key]: value}));
        assert.throws(() => manifest(directory, root, env));
    }
    fs.writeFileSync(arm, original);
    for (const key of Object.keys(env)) assert.throws(() => manifest(directory, root, {...env, [key]: 'stale'}), /Wrong release/);
    fs.rmSync(arm);
    assert.throws(() => manifest(directory, root, env), /ENOENT/);
});

test('retention preserves both native architectures and refuses a partially missing release', () => {
    const versions = ['a', 'b', 'c'].map((letter, index) => oldImage(index + 1, digest(letter)));
    assert.deepEqual(obsoleteVersions(versions, [digest('a'), digest('b')]), [3]);
    assert.throws(() => obsoleteVersions(versions, [digest('a'), digest('d')]), /Published image missing/);
});
test('cleanup retains both native digests from the extended manifest', () => {
    const legacy = mockApi();
    prune(args => {
        if (args.at(-1).includes('/releases/assets/')) return JSON.stringify({schema: 1, platform: 'linux/amd64', images: published.images, version: published.version,
            platforms: {'linux/amd64': published.images, 'linux/arm64': Object.fromEntries(kinds.map(kind => [kind, {...published.images[kind], digest: digest('b')}]))}});
        return legacy.execute(args);
    }, {now});
    assertDeletions(legacy.calls, [3]);
});

test('cleanup protects both PHP variants on both architectures in the PHP package', () => {
    const amd64 = {...published.images, 'php-8.5': {inputs: inputs(root, 'php-8.5'), digest: digest('c')}};
    const arm64 = {...amd64, php: {...amd64.php, digest: digest('b')}, 'php-8.5': {...amd64['php-8.5'], digest: digest('d')}};
    const images = ['a', 'b', 'c', 'd', 'e'].map((letter, index) => oldImage(index + 1, digest(letter)));
    const assets = {123: {...published, phpVariants: true, images: amd64, platforms: {'linux/amd64': amd64, 'linux/arm64': arm64}}};
    const api = mockApi({assets, inventories: {php: images}});
    prune(api.execute, {now});
    assert.deepEqual(deleteRequests(api.calls).map(args => args.at(-1)).filter(endpoint => endpoint.includes('/php/')), [`${packagesEndpoint}/php/versions/5`]);
    const missing = mockApi({assets, inventories: {php: images.filter(image => image.id !== 4)}});
    assert.throws(() => prune(missing.execute, {now}), /Published image missing/);
    assert.deepEqual(deleteRequests(missing.calls), []);
});

test('reproduction: protected release without manifest aborts cleanup before any DELETE request', () => {
    // Reproduction:
    // - v1.9.4 has no manifest, but its six images exist.
    // - v1.9.3 has a valid manifest and six images.
    // Cleanup must throw and make zero DELETE requests.
    const releases = [
        {tag_name: 'v1.9.4', published_at: '2026-06-01T00:00:00Z', assets: []},
        {tag_name: 'v1.9.3', published_at: '2026-05-01T00:00:00Z', assets: [{id: 193, name: manifestFilename}]}
    ];
    const manifest193 = {schema: 1, platform: 'linux/amd64', version: '1.9.3',
        images: Object.fromEntries(kinds.map(k => [k, {inputs: inputs(root, k), digest: digest('3')}]))};
    const {calls, execute} = mockApi({releases, assets: {193: manifest193}});
    assert.throws(() => prune(execute, {now}), /Protected release v1.9.4 is missing images.json manifest; refusing cleanup/);
    assert.equal(deleteRequests(calls).length, 0);
});

test('cleanup aborts with zero DELETE requests when a protected release manifest is invalid', () => {
    const releases = [{tag_name: 'v1.9.4', published_at: '2026-06-01T00:00:00Z', assets: [{id: 194, name: manifestFilename}]}];
    const invalidManifest = {schema: 1, platform: 'linux/amd64', version: '1.9.4', images: {php: {inputs: 'invalid', digest: 'invalid'}}};
    const {calls, execute} = mockApi({releases, assets: {194: invalidManifest}});
    assert.throws(() => prune(execute, {now}), /provenance/);
    assert.equal(deleteRequests(calls).length, 0);
});

test('cleanup aborts with zero DELETE requests when protected release asset API fails', () => {
    const releases = [{tag_name: 'v1.9.4', published_at: '2026-06-01T00:00:00Z', assets: [{id: 194, name: manifestFilename}]}];
    const {calls, execute} = mockApi({releases, assetFailure: true});
    assert.throws(() => prune(execute, {now}), /Asset download failed/);
    assert.equal(deleteRequests(calls).length, 0);
});

test('cleanup does not require manifests for releases that predate prebuilt-image support (< 1.9.0)', () => {
    const releases = [
        {tag_name: `v${published.version}`, published_at: '2026-06-01T00:00:00Z', assets: [{id: 123, name: manifestFilename}]},
        {tag_name: 'v1.8.9', published_at: '2025-01-01T00:00:00Z', assets: []}
    ];
    const {calls, execute} = mockApi({releases});
    prune(execute, {now});
    assertDeletions(calls, [2, 3]);
});

test('release workflow uses trusted cleanup and allows publication to proceed after a cleanup failure', () => {
    const workflowPath = path.join(__dirname, '../.github/workflows/release.yml');
    const workflowContent = fs.readFileSync(workflowPath, 'utf8');

    const trustedCleanupCheckoutPattern = /uses:\s*actions\/checkout@[^\n]+\n\s+with:\n\s+persist-credentials:\s*false\n\s+ref:\s*\$\{\{\s*github\.sha\s*\}\}\n\s+path:\s*\.cleanup-tools/g;
    const trustedCleanupCommandPattern = /node\s+\.cleanup-tools\/tests\/release\/prune-images\.cjs\s+&&\s+rm\s+-rf\s+\.cleanup-tools/g;
    const historicalCleanupCommandPattern = /run:\s*node\s+tests\/release\/prune-images\.cjs/;
    const checkoutMatches = [...workflowContent.matchAll(trustedCleanupCheckoutPattern)];
    assert.equal(checkoutMatches.length, 2, 'Both pre- and post-publication cleanups must checkout github.sha to .cleanup-tools');

    const steps = workflowContent.split(/^ {6}- /m).slice(1);
    const cleanupSteps = steps.filter(step => step.includes('run: node .cleanup-tools/tests/release/prune-images.cjs'));
    assert.equal(cleanupSteps.length, 2, 'Cleanup must run before and after the release attempt');
    for (const step of cleanupSteps) {
        assert.match(step, /^ {8}continue-on-error: true$/m);
        assert.equal([...step.matchAll(trustedCleanupCommandPattern)].length, 1, 'Run only the trusted cleanup script');
    }
    assert.deepEqual(steps.filter(step => /^ {8}continue-on-error:/m.test(step)), cleanupSteps,
        'Only cleanup may fail without failing the release');

    assert.doesNotMatch(workflowContent, historicalCleanupCommandPattern);
});

test('retrying an older release cannot invoke historical cleanup in workspace', t => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'magelens-cleanup-pin-'));
    t.after(() => fs.rmSync(directory, {recursive: true, force: true}));

    fs.mkdirSync(path.join(directory, 'tests/release'), {recursive: true});
    fs.writeFileSync(path.join(directory, 'tests/release/prune-images.cjs'), 'throw new Error("Outdated historical cleanup invoked!");');

    fs.mkdirSync(path.join(directory, '.cleanup-tools/tests/release'), {recursive: true});
    fs.mkdirSync(path.join(directory, '.cleanup-tools/bin'), {recursive: true});
    fs.copyFileSync(path.join(__dirname, 'project-path.cjs'), path.join(directory, '.cleanup-tools/tests/project-path.cjs'));
    fs.copyFileSync(path.join(__dirname, 'release/prune-images.cjs'), path.join(directory, '.cleanup-tools/tests/release/prune-images.cjs'));
    fs.copyFileSync(path.join(__dirname, 'release/legacy-missing-images.json'), path.join(directory, '.cleanup-tools/tests/release/legacy-missing-images.json'));
    fs.copyFileSync(path.join(root, 'bin/image-inputs.cjs'), path.join(directory, '.cleanup-tools/bin/image-inputs.cjs'));

    const result = execFileSync('node', ['-e', 'require("./.cleanup-tools/tests/release/prune-images.cjs"); console.log("trusted cleanup loaded");'], {cwd: directory, encoding: 'utf8'});
    assert.match(result, /trusted cleanup loaded/);
});

test('cleanup keeps the five newest releases even when all are older than three years', () => {
    const api = mockApi(retentionFixture({count: 5, ageDays: i => 1200 + i * 10}));
    prune(api.execute, {now});
    assertDeletions(api.calls, [999]);
    assert.ok(!api.calls.some(args => args.includes('POST')));
});

test('cleanup keeps all seven releases published within the last three years', () => {
    const api = mockApi(retentionFixture({count: 7, ageDays: i => i * 150}));
    prune(api.execute, {now});
    assertDeletions(api.calls, [999]);
    assert.ok(!api.calls.some(args => args.includes('POST')));
});

test('cleanup prunes eligible releases older than three years after the retirement grace period', () => {
    const api = mockApi(retentionFixture({count: 7}));
    prune(api.execute, {now});
    assertDeletions(api.calls, [999]);
    prune(api.execute, {now: now + RETIREMENT_GRACE_PERIOD_MS});
    // Two expired releases, each with six native images, plus three orphans.
    assertDeletions(api.calls, [10, 11, 20, 21, 999]);
    assert.equal(api.calls.filter(args => args.includes('POST')).length, 2);
});

test('explicitly pinned release is retained regardless of age or rank', () => {
    const api = mockApi(retentionFixture({count: 7}));
    prune(api.execute, {now, pinned: ['v2.0.2']});
    assertDeletions(api.calls, [999]);
    prune(api.execute, {now: now + RETIREMENT_GRACE_PERIOD_MS, pinned: ['v2.0.2']});
    assertDeletions(api.calls, [10, 11, 999]);
    assert.equal(api.calls.filter(args => args.includes('POST')).length, 1);
});

test('unreferenced candidate images respect the 14-day grace period', () => {
    const baseDate = new Date('2026-06-01T00:00:00Z').getTime();
    const activeDigest = digest('a');
    const freshDigest = digest('1');
    const staleDigest = digest('2');

    const versions = [
        {id: 1, name: activeDigest, created_at: '2026-05-01T00:00:00Z'},
        {id: 2, name: freshDigest, created_at: new Date(baseDate - 10 * dayMs).toISOString()},
        {id: 3, name: staleDigest, created_at: new Date(baseDate - 20 * dayMs).toISOString()}
    ];

    const obsolete = obsoleteVersions(versions, [activeDigest], [activeDigest], {now: baseDate});
    assert.deepEqual(obsolete, [3]);
});

test('shared digest is never deleted while any protected release references it', () => {
    const fixture = retentionFixture();
    fixture.assets[101].expired = true;
    fixture.assets[101].expiredAt = new Date(now - RETIREMENT_GRACE_PERIOD_MS).toISOString();
    for (const kind of ['php', 'runner-playwright']) {
        for (const platform of platforms) {
            fixture.assets[106].platforms[platform][kind].digest = fixture.assets[101].platforms[platform][kind].digest;
        }
        fixture.inventories[kind] = fixture.inventories[kind].filter(image => ![60, 61].includes(image.id));
    }
    for (const kind of kinds) fixture.inventories[kind] = fixture.inventories[kind].filter(image => image.id !== 999);
    const api = mockApi(fixture);
    prune(api.execute, {now});
    assertDeletions(api.calls, [10, 11], ['runner-cypress']);
});

test('unexpired manifest on an older release preserves its images because safe expiration cannot be established', () => {
    const api = mockApi(retentionFixture({protocol: null}));
    prune(api.execute, {now});
    assertDeletions(api.calls, [999]);
    assert.ok(!api.calls.some(args => args.includes('POST') || args.includes('PATCH')));
});

const manifestFailures = {
    '503': fixture => {fixture.failedAsset = 101;},
    'missing': fixture => {fixture.releases[0].assets = [];},
    'malformed JSON': fixture => {fixture.assets[101] = '{broken';},
    'invalid provenance': fixture => {fixture.assets[101].platforms['linux/arm64'].php.digest = 'invalid';},
    'wrong version': fixture => {fixture.assets[101].version = '2.0.99';},
    'invalid asset ID': fixture => {fixture.releases[0].assets[0].id = '../wrong';}
};
for (const [failure, applyFailure] of Object.entries(manifestFailures)) {
    test(`eligible oldest active manifest with ${failure} aborts the complete plan without mutations`, () => {
        const fixture = retentionFixture();
        applyFailure(fixture);
        const api = mockApi(fixture);
        assert.throws(() => prune(api.execute, {now}));
        assert.deepEqual(mutations(api.calls), []);
    });
}

test('real expiration retires an ordinary active manifest, selects source builds and only then deletes unshared images', async t => {
    const fixture = retentionFixture();
    // Share an old PHP digest with a protected release on ARM64.
    const shared = fixture.assets[101].platforms['linux/arm64'].php.digest;
    fixture.assets[106].platforms['linux/arm64'].php.digest = shared;
    fixture.inventories.php = fixture.inventories.php.filter(image => image.id !== 61);
    const api = mockApi(fixture);
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'magelens-expiration-'));
    t.after(() => fs.rmSync(directory, {recursive: true, force: true}));
    for (const file of ['dependencies.yaml', '.dockerignore', 'bin', 'docker']) fs.cpSync(path.join(root, file), path.join(directory, file), {recursive: true});
    fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({version: '2.0.1'}));
    const request = async url => {
        assert.equal(url, `${repositoryUrl}/releases/download/v2.0.1/${manifestFilename}`);
        const release = api.release('v2.0.1');
        const id = release.assets.find(asset => asset.name === manifestFilename).id;
        return {ok: true, status: 200, json: async () => api.asset(id)};
    };
    for (const platform of platforms) for (const runner of ['cypress', 'playwright']) {
        const selected = await resolve(directory, {MAGELENS_IMAGE_PLATFORM: platform, MAGELENS_RUNNER: runner, MAGELENS_PHP_SERIES: '8.4'}, request);
        assert.ok(Object.values(selected).every(entry => entry?.image), 'Ordinary active manifest must select prebuilt images before expiration');
    }
    prune(api.execute, {now});
    assertDeletions(api.calls, [999]);
    const retiredAtDeletion = [];
    prune((args, input) => {
        if (args.includes('DELETE')) {
            // Inspect the state at the first possible destructive operation.
            const response = api.release('v2.0.1');
            const asset = response.assets.find(a => a.name === manifestFilename);
            retiredAtDeletion.push(api.asset(asset.id));
        }
        return api.execute(args, input);
    }, {now: now + RETIREMENT_GRACE_PERIOD_MS});
    assert.ok(retiredAtDeletion.length > 0);
    for (const retired of retiredAtDeletion) assert.deepEqual(retired, {...fixture.assets[101], expired: true, expiredAt: new Date(now).toISOString()});
    for (const platform of platforms) for (const runner of ['cypress', 'playwright']) {
        assert.deepEqual(await resolve(directory, {MAGELENS_IMAGE_PLATFORM: platform, MAGELENS_RUNNER: runner, MAGELENS_PHP_SERIES: '8.4'}, request), {php: null, [`runner-${runner}`]: null});
    }
    const removed = deleteRequests(api.calls).map(args => args.at(-1));
    assert.ok(removed.includes(`${packagesEndpoint}/php/versions/10`));
    assert.ok(!removed.includes(`${packagesEndpoint}/php/versions/11`), 'Shared protected digest must survive');
    assert.equal(removed.length, 8);
    const backup = api.release('v2.0.1').assets.find(a => a.name === 'images-retired-101.json');
    assert.deepEqual(api.asset(backup.id), fixture.assets[101]);
    assert.ok(!api.calls.some(args => args.some(arg => arg.includes('/git/refs'))), 'Historical tags must never change');
    const uploadsBefore = api.calls.filter(args => args.includes('POST')).length;
    prune(api.execute, {now: now + RETIREMENT_GRACE_PERIOD_MS});
    assert.equal(api.calls.filter(args => args.includes('POST')).length, uploadsBefore, 'Already expired manifests need no replacement');
});

for (const failure of ['uploadFailure', 'renameFailure', 'readbackFailure']) {
    test(`expiration ${failure} fails distinctly and makes zero DELETE requests`, () => {
        const api = mockApi({...retentionFixture(), [failure]: true});
        assert.throws(() => prune(api.execute, {now}), expirationApiErrorPattern);
        assert.deepEqual(deleteRequests(api.calls), []);
    });
}

for (const kind of kinds) for (const platform of platforms) {
    test(`missing protected non-latest ${platform} ${kind} blocks deletion of unrelated orphans`, () => {
        const fixture = retentionFixture();
        const missing = fixture.assets[105].platforms[platform][kind].digest;
        fixture.inventories[kind] = fixture.inventories[kind].filter(image => image.name !== missing);
        const api = mockApi(fixture);
        assert.throws(() => prune(api.execute, {now}), /Published image missing/);
        assert.deepEqual(mutations(api.calls), []);
    });
}

for (const timestamp of [undefined, null, '', 'not-a-date', '2026-02-30T00:00:00Z', '1']) {
    test(`unknown candidate creation time (${JSON.stringify(timestamp)}) blocks the complete plan`, () => {
        const fixture = retentionFixture();
        // Put it in the final package so earlier valid deletion candidates have
        // already been planned; none may be executed, including expiration.
        fixture.inventories['runner-playwright'].at(-1).created_at = timestamp;
        const api = mockApi(fixture);
        assert.throws(() => prune(api.execute, {now}), /Unknown image creation time/);
        assert.deepEqual(mutations(api.calls), []);
    });
}

test('injected clock keeps young candidates and expires them at the exact 14-day boundary', () => {
    const boundary = now - 14 * dayMs;
    const versions = [
        {id: 1, name: digest('1'), created_at: new Date(boundary + 1).toISOString()},
        {id: 2, name: digest('2'), created_at: new Date(boundary).toISOString()},
        {id: 3, name: digest('3'), created_at: new Date(boundary - 1).toISOString()},
        {id: 4, name: digest('4'), created_at: new Date(now + 1).toISOString()}
    ];
    assert.deepEqual(obsoleteVersions(versions, [], [], {now}), [2, 3]);
    assert.deepEqual(obsoleteVersions(versions, [], [], {now: now - 1}), [3]);
});

test('the latest release stays protected even outside the five newest and the three-year window', () => {
    const fixture = retentionFixture();
    const api = mockApi({...fixture, latestTag: 'v2.0.1'});
    prune(api.execute, {now});
    assertDeletions(api.calls, [999]);
    assert.ok(!api.calls.some(args => args.includes('POST')));
});

test('a release spanning a leap day stays active through its third anniversary', () => {
    const fixture = retentionFixture();
    fixture.releases[0].published_at = '2023-06-01T00:00:00Z';
    const anniversary = Date.parse('2026-06-01T00:00:00Z');
    const api = mockApi(fixture);
    prune(api.execute, {now: anniversary});
    assert.ok(!api.calls.some(args => args.includes('POST')));
    prune(api.execute, {now: anniversary + 1});
    assert.equal(api.calls.filter(args => args.includes('POST')).length, 1);
    assertDeletions(api.calls, [999]);
});

for (const protocol of [null, 2]) {
    test(`unsupported expiration contract (${protocol}) preserves historical images without rewriting the manifest`, () => {
        const api = mockApi(retentionFixture({protocol}));
        prune(api.execute, {now});
        assertDeletions(api.calls, [999]);
        assert.ok(!api.calls.some(args => args.includes('POST') || args.includes('PATCH')));
    });
}

for (const corruption of ['upload content', 'rename acknowledgement', 'canonical asset']) {
    test(`expiration with incorrect ${corruption} aborts before image deletion`, () => {
        const api = mockApi(retentionFixture());
        assert.throws(() => prune((args, input) => {
            const result = api.execute(args, input);
            if (corruption === 'upload content' && args.at(-1).endsWith('/assets/10001')) return JSON.stringify({...JSON.parse(result), expired: false});
            if (corruption === 'rename acknowledgement' && args.includes('PATCH')) return JSON.stringify({...JSON.parse(result), name: 'wrong.json'});
            if (corruption === 'canonical asset' && args.at(-1).includes('/releases/tags/')) return JSON.stringify({...JSON.parse(result), assets: []});
            return result;
        }, {now}), expirationVerificationErrorPattern);
        assert.deepEqual(deleteRequests(api.calls), []);
    });
}

test('all exact legacy exceptions retain available digests and never apply to the latest release', () => {
    const exceptions = require('./release/legacy-missing-images.json');
    for (const [version, entries] of Object.entries(exceptions)) {
        const images = Object.fromEntries(kinds.map(kind => [kind, {inputs: published.images[kind].inputs, digest: entries['linux/amd64'][kind]}]));
        const historical = {schema: 1, version, platform: 'linux/amd64', images};
        const options = {historicalReleases: [{tag_name: `v${version}`, assets: [{id: 124, name: manifestFilename}]}], assets: {124: historical}};
        const absent = mockApi(options);
        prune(absent.execute, {now});
        assertDeletions(absent.calls, [2, 3]);
        const present = mockApi({...options, packageVersions: endpoint => {
            const kind = packageKind(endpoint);
            return [[oldImage(1, digest('a')), oldImage(2, images[kind].digest), oldImage(3, digest('0'))]];
        }});
        prune(present.execute, {now});
        assertDeletions(present.calls, [3]);
        const latest = mockApi({...options, latestTag: `v${version}`});
        assert.throws(() => prune(latest.execute, {now}), /Published image missing/);
        assert.deepEqual(mutations(latest.calls), []);
    }
});

test('retirement stays valid after installer revisions and missing images remain mandatory for actual pins', t => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'magelens-retirement-revision-'));
    t.after(() => fs.rmSync(directory, {recursive: true, force: true}));
    const files = ['bin/image-inputs.cjs', 'bin/prepare-images', 'tests/release/prune-images.cjs', 'tests/release/legacy-missing-images.json', 'tests/project-path.cjs'];
    for (const file of files) {
        const target = path.join(directory, file);
        fs.mkdirSync(path.dirname(target), {recursive: true});
        fs.copyFileSync(file.startsWith('tests/') ? path.join(__dirname, '..', file) : path.join(root, file), target);
    }
    const cleanupPath = path.join(directory, 'tests/release/prune-images.cjs');
    const api = mockApi(retentionFixture());
    const first = require(cleanupPath).prune;
    first(api.execute, {now});
    first(api.execute, {now: now + RETIREMENT_GRACE_PERIOD_MS});
    assert.ok(!api.versions('php').some(image => image.id === 10), 'The retired digest was actually removed');
    fs.appendFileSync(path.join(directory, 'bin/prepare-images'), '\n# A later installer revision.\n');
    fs.appendFileSync(path.join(directory, 'bin/image-inputs.cjs'), '\n// The expiration contract is unchanged.\n');
    delete require.cache[cleanupPath];
    delete require.cache[path.join(directory, 'bin/image-inputs.cjs')];
    api.calls.length = 0;
    require(cleanupPath).prune(api.execute, {now: now + RETIREMENT_GRACE_PERIOD_MS + 1});
    assert.deepEqual(mutations(api.calls), []);
    assert.throws(() => require(cleanupPath).prune(api.execute, {
        now: now + RETIREMENT_GRACE_PERIOD_MS + 1, pinned: ['v2.0.1']
    }), /Published image missing/);
    assert.deepEqual(mutations(api.calls), []);
});

test('an interrupted second rename resumes the original retirement and observes the exact retirement grace boundary', () => {
    const api = mockApi({...retentionFixture(), failSecondRenameOnce: true});
    assert.throws(() => prune(api.execute, {now}), /HTTP 503/);
    assertDeletions(api.calls, []);
    assert.deepEqual(api.release('v2.0.1').assets.map(asset => asset.name).sort(), ['images-expired.json', 'images-retired-101.json']);
    assert.ok(api.versions('php').some(image => image.id === 10));
    prune(api.execute, {now: now + 1});
    assertDeletions(api.calls, [999]);
    const canonical = api.release('v2.0.1').assets.find(asset => asset.name === manifestFilename);
    assert.equal(api.asset(canonical.id).expiredAt, new Date(now).toISOString(), 'Recovery must preserve the original retirement time');
    prune(api.execute, {now: now + RETIREMENT_GRACE_PERIOD_MS - 1});
    assertDeletions(api.calls, [999]);
    prune(api.execute, {now: now + RETIREMENT_GRACE_PERIOD_MS});
    assertDeletions(api.calls, [10, 11, 999]);
    assert.equal(api.calls.filter(args => args.includes('POST')).length, 1);
    assert.equal(api.calls.filter(args => args.includes('PATCH') && args.at(-1).endsWith('/assets/101')).length, 1);
});

test('retire, republish and interrupted retirement recover while preserving the older audit backup', () => {
    const fixture = retentionFixture();
    const first = mockApi(fixture);
    prune(first.execute, {now});
    // The publisher replaces the canonical asset while retaining audit backups.
    fixture.releases[0] = first.release('v2.0.1');
    fixture.releases[0].assets = fixture.releases[0].assets.filter(a => a.name !== manifestFilename);
    fixture.releases[0].assets.push({id: 20001, name: manifestFilename});
    fixture.assets[20001] = structuredClone(fixture.assets[101]);
    fixture.assets[20001].platforms['linux/arm64'].php.inputs = '0'.repeat(64);
    const api = mockApi({...fixture, failSecondRenameOnce: true});
    const retiredAt = now + 1;
    assert.throws(() => prune(api.execute, {now: retiredAt}), /HTTP 503/);
    assertDeletions(api.calls, []);
    assert.deepEqual(api.release('v2.0.1').assets.map(a => a.name).sort(), [
        'images-expired.json', 'images-retired-101.json', 'images-retired-20001.json'
    ]);
    prune(api.execute, {now: retiredAt + 1});
    const release = api.release('v2.0.1');
    const canonical = release.assets.find(a => a.name === manifestFilename);
    assert.deepEqual(api.asset(canonical.id), {...fixture.assets[20001], expired: true, expiredAt: new Date(retiredAt).toISOString()});
    for (const id of [101, 20001]) {
        assert.ok(release.assets.some(a => a.id === id && a.name === `images-retired-${id}.json`));
        assert.deepEqual(api.asset(id), fixture.assets[id]);
    }
    assertDeletions(api.calls, [999]);
    assert.equal(api.calls.filter(args => args.includes('POST')).length, 1);
});

const interruptedFailures = {
    'ambiguous backups': fixture => {
        fixture.releases[0].assets.push({id: 10201, name: 'images-retired-10201.json'});
        fixture.assets[10201] = structuredClone(fixture.assets[101]);
    },
    'missing backup': fixture => {fixture.releases[0].assets.shift();},
    'missing stage': fixture => {fixture.releases[0].assets.pop();},
    'wrong backup name': fixture => {fixture.releases[0].assets[0].name = 'images-retired-999.json';},
    'wrong version': fixture => {fixture.assets[10001].version = '2.0.99';},
    'unexpired stage': fixture => {fixture.assets[10001].expired = false;},
    'different provenance': fixture => {fixture.assets[10001].platforms['linux/arm64'].php.inputs = '0'.repeat(64);},
    'invalid timestamp': fixture => {fixture.assets[10001].expiredAt = 'invalid';},
    'future timestamp': fixture => {fixture.assets[10001].expiredAt = new Date(now + 1).toISOString();},
    'missing timestamp': fixture => {delete fixture.assets[10001].expiredAt;}
};
for (const [failure, applyFailure] of Object.entries(interruptedFailures)) {
    test(`unexplained or invalid interrupted retirement (${failure}) fails before any mutation`, () => {
        const fixture = retentionFixture();
        fixture.releases[0].assets = [{id: 101, name: 'images-retired-101.json'}, {id: 10001, name: 'images-expired.json'}];
        fixture.assets[10001] = {...structuredClone(fixture.assets[101]), expired: true, expiredAt: new Date(now).toISOString()};
        applyFailure(fixture);
        const api = mockApi(fixture);
        assert.throws(() => prune(api.execute, {now}));
        assert.deepEqual(mutations(api.calls), []);
    });
}

test('interrupted retirement still validates every protected digest before repairing assets', () => {
    const fixture = retentionFixture();
    const api = mockApi({...fixture, failSecondRenameOnce: true});
    assert.throws(() => prune(api.execute, {now}), /HTTP 503/);
    api.execute(['--method', 'DELETE', `${packagesEndpoint}/runner-playwright/versions/51`]);
    api.calls.length = 0;
    assert.throws(() => prune(api.execute, {now: now + 1}), /Published image missing/);
    assert.deepEqual(mutations(api.calls), []);
});

test('previously retired manifests without the new contract do not reactivate after their images were removed', () => {
    const fixture = retentionFixture({protocol: null});
    fixture.assets[101].expired = true;
    for (const kind of kinds) fixture.inventories[kind] = fixture.inventories[kind].filter(image => ![10, 11].includes(image.id));
    const api = mockApi(fixture);
    prune(api.execute, {now});
    assertDeletions(api.calls, [999]);
    assert.ok(!api.calls.some(args => args.includes('POST') || args.includes('PATCH')));
});

test('retention protects old prereleases and the five most recent stable releases', () => {
    const fixture = retentionFixture({ageDays: i => 1200 + i * 10});
    fixture.releases[0].prerelease = true;
    const api = mockApi({...fixture, latestTag: fixture.releases[1].tag_name});
    prune(api.execute, {now});
    assertDeletions(api.calls, [999]);
    assert.ok(!api.calls.some(args => args.includes('POST')));
});

test('retention also works before the first stable release', () => {
    const fixture = retentionFixture({count: 1, ageDays: () => 1200});
    fixture.releases[0].prerelease = true;
    const api = mockApi(fixture);
    prune(api.execute, {now});
    assertDeletions(api.calls, [999]);
    assert.ok(!api.calls.some(args => args.at(-1).endsWith('/latest')));
});

for (const [failure, invalidate, diagnostic] of [
    ['missing images.json', fixture => { fixture.releases[0].assets = []; }, /missing images.json/],
    ['missing ARM64 manifest digest', fixture => {
        delete fixture.assets[101].platforms['linux/arm64']['runner-playwright'].digest;
    }, /Invalid linux\/arm64 runner-playwright image provenance/],
    ['missing ARM64 registry digest', fixture => {
        const digest = fixture.assets[101].platforms['linux/arm64']['runner-playwright'].digest;
        fixture.inventories['runner-playwright'] = fixture.inventories['runner-playwright'].filter(image => image.name !== digest);
    }, /Published image missing; refusing cleanup/]
]) {
    test(`cleanup preserves all releases and images when an older prerelease has ${failure}`, () => {
        for (const count of [1, 2]) {
            const fixture = retentionFixture({count});
            for (const release of fixture.releases) release.prerelease = true;
            invalidate(fixture);
            const {execute, calls} = mockApi(fixture);
            assert.throws(() => prune(execute, {now}), diagnostic);
            assert.deepEqual(mutations(calls), []);
        }
    });
}

const manifestChecksum = bytes => createHash('sha256').update(bytes).digest('hex');

function prereleaseFixture() {
    const sha = 'a'.repeat(40);
    const entries = Object.fromEntries(platforms.map((platform, index) => [platform, Object.fromEntries(
        variants.map((kind, kindIndex) => [kind, {inputs: inputs(root, kind), digest: digest(String(index * 4 + kindIndex + 1))}])
    )]));
    const manifest = {
        ...published, phpVariants: true, releaseCommit: sha, platforms: entries,
        images: entries['linux/amd64']
    };
    const tag = `v${manifest.version}`;
    const state = {
        commit: sha, latest: 'v1.10.0', manifest,
        release: {id: 42, tag_name: tag, draft: false, prerelease: true, assets: [{id: 17, name: manifestFilename}]}
    };
    const calls = [];
    const images = new Map();
    for (const [platform, variants] of Object.entries(entries)) {
        const [Os, Architecture] = platform.split('/');
        for (const [kind, {digest, inputs}] of Object.entries(variants)) {
            images.set(`${imageRegistry}/${packageFor(kind)}@${digest}`, {
                Digest: digest, Os, Architecture, Labels: {'org.magelens.inputs': inputs}
            });
        }
    }
    const missing = () => { throw Object.assign(new Error('Missing GitHub resource'), {stderr: 'gh: Not Found (HTTP 404)'}); };
    const manifestBytes = () => Buffer.from(JSON.stringify(state.manifest, null, 2) + '\n');
    const checksum = manifestChecksum(manifestBytes());
    const get = (args, raw = false) => {
        calls.push(args);
        switch (args.at(-1)) {
            case `${releasesEndpoint}/tags/${tag}`:
                return !state.release || state.release.draft ? missing() : structuredClone(state.release);
            case `${releasesEndpoint}?per_page=100`:
                return [state.release ? [structuredClone(state.release)] : []];
            case `repos/${repository}/git/ref/tags/${tag}`:
                return state.commit ? {object: {type: 'commit', sha: state.commit}} : missing();
            case `${releasesEndpoint}/assets/17`:
                assert.equal(raw, true, 'Downloads must preserve the manifest bytes');
                state.release.assets[0].download_count = (state.release.assets[0].download_count || 0) + 1;
                return state.manifestBytes ?? manifestBytes();
            case `${releasesEndpoint}/42`:
                assert.deepEqual(args.slice(0, -1), ['--method', 'PATCH', '-F', 'prerelease=false', '-f', 'make_latest=true']);
                state.release.prerelease = false;
                state.latest = tag;
                return structuredClone(state.release);
            default:
                throw new Error(`Unexpected GitHub request: ${args.join(' ')}`);
        }
    };
    const probed = [];
    const probe = reference => {
        probed.push(reference);
        if (!images.has(reference)) throw new Error(`Missing registry image ${reference}`);
        return images.get(reference);
    };
    return {get, probe, tag, sha, state, calls, probed, images, manifestBytes, checksum};
}

test('published prereleases and stable releases prevent the publisher from overwriting the tag', () => {
    const {get, tag, sha, state, calls} = prereleaseFixture();
    assert.equal(publicationStatus(tag, sha, get), 'published');
    state.release.prerelease = false;
    assert.equal(publicationStatus(tag, sha, get), 'published');
    assert.throws(() => publicationStatus(tag, 'b'.repeat(40), get), /different commit/);
    state.release.draft = true;
    assert.equal(publicationStatus(tag, sha, get), 'draft');
    state.release = null;
    assert.equal(publicationStatus(tag, sha, get), 'tagged');
    state.commit = null;
    assert.equal(publicationStatus(tag, sha, get), 'new');
    assert.deepEqual(mutations(calls), []);
});

test('promotion uses the published manifest and updates only the release state, once', () => {
    const {get, probe, tag, sha, state, calls, probed, images, manifestBytes, checksum} = prereleaseFixture();
    const assetIds = state.release.assets.map(asset => asset.id);
    assert.equal(promote(tag, checksum, get, probe), true);
    assert.deepEqual(probed, [...images.keys()]);
    assert.equal(state.latest, tag);
    assert.equal(state.commit, sha);
    assert.equal(manifestChecksum(manifestBytes()), checksum);
    assert.deepEqual(state.release.assets.map(asset => asset.id), assetIds);
    assert.equal(mutations(calls).length, 1);

    state.latest = 'v9.0.0';
    assert.equal(promote(tag, checksum, get, probe), false);
    assert.deepEqual(probed, [...images.keys()]);
    assert.equal(state.latest, 'v9.0.0');
    assert.equal(mutations(calls).length, 1);
});

for (const [failure, arrange, message] of [
    ['missing manifest', ({state}) => { state.release.assets = []; }, /Expected one images.json/],
    ['moved tag', ({state}) => { state.commit = 'b'.repeat(40); }, /does not match the qualified commit/],
    ['incomplete image set', ({state}) => { delete state.manifest.platforms['linux/arm64']; }, /Invalid image manifest platforms/],
    ['missing arm64 digest', ({images}) => { images.delete([...images.keys()].at(-1)); }, /Missing registry image/],
    ['wrong architecture', ({images}) => { images.get([...images.keys()].at(-1)).Architecture = 'amd64'; }, /Wrong image platform/]
]) {
    test(`promotion preserves Latest when verification finds this issue: ${failure}`, () => {
        const fixture = prereleaseFixture();
        arrange(fixture);
        const checksum = manifestChecksum(fixture.manifestBytes());
        assert.throws(() => promote(fixture.tag, checksum, fixture.get, fixture.probe), message);
        assert.equal(fixture.state.latest, 'v1.10.0');
        assert.equal(fixture.state.release.prerelease, true);
        assert.deepEqual(mutations(fixture.calls), []);
    });
}

test('promotion requires the recorded prerelease checksum', () => {
    const {tag, get, probe, calls} = prereleaseFixture();
    for (const checksum of [undefined, '', 'not-a-checksum']) {
        assert.throws(() => promote(tag, checksum, get, probe), /checksum recorded/);
    }
    assert.deepEqual(calls, []);
});

test('promotion rejects a replacement ARM64 Playwright image for the same tag and commit', () => {
    const {tag, checksum, get, probe, probed, state, images, calls} = prereleaseFixture();
    const entry = state.manifest.platforms['linux/arm64']['runner-playwright'];
    const ref = `${imageRegistry}/runner-playwright@${entry.digest}`;
    entry.digest = digest('b');
    images.set(`${imageRegistry}/runner-playwright@${entry.digest}`, {...images.get(ref), Digest: entry.digest});
    assert.throws(() => promote(tag, checksum, get, probe), /checksum differs from the verified prerelease/);
    assert.deepEqual(probed, []);
    assert.deepEqual(mutations(calls), []);
    assert.equal(state.latest, 'v1.10.0');
});

test('promotion checks the manifest bytes, including whitespace', () => {
    const {tag, checksum, get, probe, state, calls} = prereleaseFixture();
    state.manifestBytes = Buffer.from(JSON.stringify(state.manifest));
    assert.throws(() => promote(tag, checksum, get, probe), /checksum differs from the verified prerelease/);
    assert.deepEqual(mutations(calls), []);
});

test('promotion checks that the verified asset is still attached before updating Latest', () => {
    const {tag, checksum, get, probe, state, calls} = prereleaseFixture();
    const replaced = reference => {
        state.release.assets[0].id = 18;
        return probe(reference);
    };
    assert.throws(() => promote(tag, checksum, get, replaced), /Release manifest changed during verification/);
    assert.deepEqual(mutations(calls), []);
    assert.equal(state.latest, 'v1.10.0');
});
