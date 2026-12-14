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
const {
    inputs, packages: kinds, select, resolve, validateManifest, confirmExpiration,
    repositoryUrl, imageRegistry, platforms, manifestFilename, expirationProtocol
} = require(projectFile('bin/image-inputs.cjs'));
const {synchronize} = require(projectFile('docker/runner/sync-node-modules.cjs'));
const {retentionFixture} = require('./release/image-fixtures.cjs');
const root = projectFile();
const immutableImagePattern = /^ghcr\.io\/magelens\/[a-z-]+@sha256:[a-f0-9]{64}$/;
const sourcePhpBuildPattern = /source-php/;
const sourceRunnerBuildPattern = /"build","--pull","runner"/;
const prebuiltPullPattern = /"pull"|verifyInstalled/;
function temporary(t) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'magelens-images-'));
    t.after(() => fs.rmSync(directory, {recursive: true, force: true}));
    return directory;
}
function candidate() {
    return {schema: 1, version: require(projectFile('package.json')).version, platform: 'linux/amd64', images: Object.fromEntries(kinds.map(kind =>
        [kind, {inputs: inputs(root, kind), digest: 'sha256:' + 'b'.repeat(64)}]))};
}
function withPhp85(legacy) {
    const images = {...legacy.images, 'php-8.5': {inputs: inputs(root, 'php-8.5'), digest: 'sha256:' + 'c'.repeat(64)}};
    const arm = {...images, php: {...images.php, digest: 'sha256:' + 'e'.repeat(64)},
        'php-8.5': {...images['php-8.5'], digest: 'sha256:' + 'd'.repeat(64)}};
    return {...legacy, phpVariants: true, images, platforms: {'linux/amd64': images, 'linux/arm64': arm}};
}
test('selects only immutable images with matching release, input hash and tested architecture', () => {
    for (const runner of ['cypress', 'playwright']) {
        const selected = select(root, candidate(), 'linux/amd64', runner, '8.4');
        for (const entry of Object.values(selected)) assert.match(entry.image, immutableImagePattern);
        assert.deepEqual(Object.values(select(root, candidate(), 'linux/arm64', runner, '8.4')), [null, null]);
        const stale = candidate(); stale.version = '0.0.0';
        assert.deepEqual(Object.values(select(root, stale, 'linux/amd64', runner, '8.4')), [null, null]);
        const mixed = candidate(); mixed.images.php.inputs = '0'.repeat(64);
        assert.equal(select(root, mixed, 'linux/amd64', runner, '8.4').php, null);
        assert.ok(select(root, mixed, 'linux/amd64', runner, '8.4')[`runner-${runner}`]);
    }
});
test('selects the requested PHP variant and platform from the same package', () => {
    const legacy = candidate();
    assert.equal(select(root, legacy, legacy.platform, 'cypress', '8.5').php, null);
    const manifest = withPhp85(legacy);
    for (const [platform, expected] of Object.entries(manifest.platforms)) {
        for (const [series, kind] of [['8.4', 'php'], ['8.5', 'php-8.5']]) {
            const selected = select(root, manifest, platform, 'cypress', series);
            assert.equal(selected.php.image, `${imageRegistry}/php@${expected[kind].digest}`);
        }
    }
    delete manifest.platforms['linux/arm64']['php-8.5'];
    assert.throws(() => validateManifest(manifest), /linux\/arm64 php-8.5 image provenance/);
});
test('rejects tags and malformed manifests', () => {
    for (const digest of ['latest', 'sha256:no', 'sha256:' + 'f'.repeat(63), 'x\nservices:']) {
        const value = candidate(); value.images.php.digest = digest;
        assert.throws(() => validateManifest(value), /provenance/);
    }

});
test('patch and PHP source changes invalidate their images; custom package dependencies do not', t => {
    const directory = temporary(t);
    for (const file of ['dependencies.yaml', '.dockerignore', 'package.json', 'bin', 'docker']) fs.cpSync(path.join(root, file), path.join(directory, file), {recursive: true});
    const before = Object.fromEntries(kinds.map(kind => [kind, inputs(directory, kind)]));
    fs.appendFileSync(path.join(directory, 'package.json'), '\n');
    assert.equal(inputs(directory, 'runner-cypress'), before['runner-cypress']);
    fs.appendFileSync(path.join(directory, 'docker/runner/cypress-source/runner-fixes.patch'), '\n');
    assert.notEqual(inputs(directory, 'runner-cypress'), before['runner-cypress']);
    assert.equal(inputs(directory, 'php'), before.php);
    fs.appendFileSync(path.join(directory, 'docker/php/collect.php'), '\n');
    assert.notEqual(inputs(directory, 'php'), before.php);
});
test('only a selected local template archive changes runner image identity', t => {
    const directory = temporary(t);
    for (const file of ['dependencies.yaml', '.dockerignore', 'bin', 'docker']) fs.cpSync(path.join(root, file), path.join(directory, file), {recursive: true});
    const manifest = path.join(directory, 'package.json');
    fs.writeFileSync(manifest, JSON.stringify({devDependencies: {}}));
    const before = inputs(directory, 'runner-playwright');
    const php = inputs(directory, 'php');
    fs.mkdirSync(path.join(directory, '.runtime'));
    const archive = path.join(directory, '.runtime/template-coverage.tgz');
    fs.writeFileSync(archive, 'first');
    assert.equal(inputs(directory, 'runner-playwright'), before);
    fs.writeFileSync(manifest, JSON.stringify({devDependencies: {'@magelens/magento-template-coverage': 'file:.runtime/template-coverage.tgz'}}));
    const first = inputs(directory, 'runner-playwright');
    assert.notEqual(first, before);
    fs.writeFileSync(archive, 'second');
    assert.notEqual(inputs(directory, 'runner-playwright'), first);
    assert.equal(inputs(directory, 'php'), php);
});
function dependencyFixture(t) {
    const directory = temporary(t);
    for (const name of ['project', 'bundled']) {
        const target = path.join(directory, name);
        fs.mkdirSync(target);
        fs.writeFileSync(path.join(target, 'package.json'), '{"name":"fixture"}');
        fs.writeFileSync(path.join(target, 'package-lock.json'), '{"lockfileVersion":3}');
        fs.mkdirSync(path.join(target, 'node_modules'));
        fs.writeFileSync(path.join(target, 'node_modules/module'), name);
    }
    const project = path.join(directory, 'project'), bundled = path.join(directory, 'bundled');
    fs.symlinkSync('module', path.join(bundled, 'node_modules/link'));
    execFileSync('tar', ['czf', path.join(bundled, 'node_modules.tar.gz'), '-C', bundled, 'node_modules']);
    return {project, bundled};
}
test('bundled dependencies replace stale volume entries and are reused on reinstall', t => {
    const {project, bundled} = dependencyFixture(t);
    const execute = (command, args, options) => {
        assert.equal(command, 'tar', 'Matching locks must not run npm ci');
        return execFileSync(command, args, options);
    };
    assert.equal(synchronize(project, bundled, execute), 'bundled');
    assert.equal(fs.readFileSync(path.join(project, 'node_modules/module'), 'utf8'), 'bundled');
    assert.equal(fs.readlinkSync(path.join(project, 'node_modules/link')), 'module');
    assert.equal(synchronize(project, bundled, () => assert.fail('No reinstall needed')), 'unchanged');
});
test('custom locks install once; failures never mark an incomplete dependency volume as current', t => {
    const {project, bundled} = dependencyFixture(t);
    fs.appendFileSync(path.join(project, 'package-lock.json'), '\n');
    let calls = 0;
    const execute = (command, args, options) => {
        assert.equal(command, 'npm'); assert.equal(args[0], 'ci'); assert.ok(args.includes('--ignore-scripts'));
        assert.equal(options.cwd, project); calls++;
        if (calls === 1) throw new Error('Registry unavailable');
        fs.writeFileSync(path.join(project, 'node_modules/custom'), 'installed');
    };
    assert.throws(() => synchronize(project, bundled, execute), /Registry unavailable/);
    assert.equal(fs.existsSync(path.join(project, 'node_modules/.magelens-dependencies')), false);
    assert.equal(synchronize(project, bundled, execute), 'installed');
    assert.equal(synchronize(project, bundled, execute), 'unchanged');
    assert.equal(calls, 2);
});
test('both installer entry points advertise the explicit source mode', () => {
    for (const entry of ['install.sh', 'bin/install']) {
        const result = spawnSync('bash', [entry, '--help'], {cwd: root, encoding: 'utf8'});
        assert.equal(result.status, 0, result.stderr);
        assert.match(result.stdout, /--build-from-source/);
    }
});

function prepareFixture(t) {
    const directory = temporary(t);
    for (const file of ['dependencies.yaml', 'bin/common', 'bin/dependencies', 'bin/compose-project', 'bin/prepare-images']) {
        fs.mkdirSync(path.dirname(path.join(directory, file)), {recursive: true});
        fs.copyFileSync(path.join(root, file), path.join(directory, file));
    }
    fs.mkdirSync(path.join(directory, '.runtime'));
    fs.writeFileSync(path.join(directory, '.runtime/install-profile'), 'luma cypress mageos\n');
    fs.writeFileSync(path.join(directory, '.runtime/compose-project-name'), 'image-test\n');
    fs.writeFileSync(path.join(directory, '.env'), 'COMPOSE_PROJECT_NAME=image-test\n');
    fs.writeFileSync(path.join(directory, 'bin/build-php-image'), '#!/bin/sh\necho source-php >> "$MOCK_LOG"\n', {mode: 0o755});
    fs.mkdirSync(path.join(directory, 'commands'));
    fs.writeFileSync(path.join(directory, 'commands/docker'), `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(process.env.MOCK_LOG, JSON.stringify(args) + '\\n');
async function main() {
let selected = JSON.parse(process.env.MOCK_SELECTION);
if (args[0] === 'info') console.log(process.env.MOCK_ARCH || 'linux/x86_64');
if (args.includes('resolve') || args.includes('confirm-expiration')) {
    if (process.env.MOCK_MANIFEST_FILE) {
        const resolver = require(process.cwd() + '/bin/image-inputs.cjs');
        const request = async (url, options) => {
            fs.appendFileSync(process.env.MOCK_LOG, JSON.stringify({lookup: url, cache: options.cache}) + '\\n');
            const response = JSON.parse(fs.readFileSync(process.env.MOCK_MANIFEST_FILE));
            if (response.error) throw new Error(response.error);
            return {status: response.status, ok: response.status === 200, json: async () => response.manifest};
        };
        const env = {...process.env, MAGELENS_IMAGE_PLATFORM: args.find(arg => arg.startsWith('MAGELENS_IMAGE_PLATFORM=')).split('=')[1]};
        const action = args.includes('resolve') ? resolver.resolve : resolver.confirmExpiration;
        selected = await action(process.cwd(), env, request);
    }
    fs.writeFileSync('.runtime/prebuilt-images.json', JSON.stringify(selected));
    if (args.includes('resolve') && process.env.MOCK_AFTER_RESOLVE) require(process.env.MOCK_AFTER_RESOLVE).retireDuringInstallation();
}
if (fs.existsSync('.runtime/prebuilt-images.json')) selected = JSON.parse(fs.readFileSync('.runtime/prebuilt-images.json'));
if (args[0] === 'pull' && process.env.MOCK_REGISTRY_FILE) {
    const images = JSON.parse(fs.readFileSync(process.env.MOCK_REGISTRY_FILE));
    if (!images.includes(args[1])) {
        console.error(process.env.MOCK_PULL_ERROR || 'Error response from daemon: manifest unknown');
        process.exit(Number(process.env.MOCK_PULL_STATUS || 1));
    }
}
if (args.includes('/images.json') || args.some(arg => arg.includes('require("/images.json")'))) {
    const data = JSON.parse(fs.readFileSync('.runtime/prebuilt-images.json'));
    console.log(data[args.at(-2)]?.[args.at(-1)] || '');
}
if (args[0] === 'image' && args[1] === 'inspect') {
    const entry = Object.values(selected).find(entry => entry?.image === args.at(-1));
    console.log(process.env.MOCK_BAD_LABEL === '1' ? 'stale' : entry.inputs);
}
if (args.some(arg => arg.includes('verifyInstalled')) && process.env.MOCK_BAD_CYPRESS === '1') process.exit(3);
}
main().catch(error => {console.error(error.message); process.exitCode = 1;});
`, {mode: 0o755});
    // Backoff timing is covered by the download tests; keep pull-failure fixtures deterministic.
    fs.writeFileSync(path.join(directory, 'commands/sleep'), '#!/bin/sh\nexit 0\n', {mode: 0o755});
    const log = path.join(directory, 'calls');
    return {directory, run: (mode = '0', extra = {}, selected = select(root, candidate(), 'linux/amd64', 'cypress', '8.4'), php = '') => {
        fs.writeFileSync(log, '');
        fs.writeFileSync(path.join(directory, '.runtime/install-profile'), `luma ${extra.MAGELENS_RUNNER || 'cypress'} mageos${php ? ` ${php}` : ''}\n`);
        const result = spawnSync('bash', ['bin/prepare-images', 'fixture:node', mode], {cwd: directory, encoding: 'utf8', env: {
            ...process.env, COMPOSE_PROJECT_NAME: 'image-test',
            PATH: `${directory}/commands:${process.env.PATH}`, MOCK_LOG: log, MOCK_SELECTION: JSON.stringify(selected), ...extra
        }});
        return {...result, calls: fs.readFileSync(log, 'utf8')};
    }};
}
test('prebuilt installation pulls digests, checks Cypress and builds only the local PHP account layer', t => {
    const {directory, run} = prepareFixture(t);
    const result = run();
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.calls, /source-php|"build","--pull","runner"/);
    assert.match(result.calls, /verifyInstalled/);
    assert.match(result.calls, /"build","phpfpm"/);
    const overlay = fs.readFileSync(path.join(directory, '.runtime/compose.images.yaml'), 'utf8');
    assert.match(overlay, /docker\/php\/uid.Dockerfile/);
    assert.match(overlay, /build: !reset null/);
    assert.match(overlay, /runner-cypress@sha256:/);
});
test('explicit source build ignores release manifests and removes an earlier prebuilt override', t => {
    const {directory, run} = prepareFixture(t);
    fs.writeFileSync(path.join(directory, '.runtime/compose.images.yaml'), 'stale');
    const result = run('1');
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.calls, sourcePhpBuildPattern);
    assert.match(result.calls, sourceRunnerBuildPattern);
    assert.doesNotMatch(result.calls, /"resolve"|"pull"|verifyInstalled/);
    assert.equal(fs.existsSync(path.join(directory, '.runtime/compose.images.yaml')), false);
});
test('stale labels and Cypress provenance stop installation before any build', t => {
    for (const setting of ['MOCK_BAD_LABEL', 'MOCK_BAD_CYPRESS']) {
        const {run} = prepareFixture(t);
        const result = run('0', {[setting]: '1'});
        assert.notEqual(result.status, 0);
        assert.doesNotMatch(result.calls, /source-php|"build"/);
    }
});
test('missing compatible images build locally', t => {
    const {run} = prepareFixture(t);
    const result = run('0', {MOCK_ARCH: 'linux/aarch64'}, {});
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.calls, /MAGELENS_IMAGE_PLATFORM=linux\/arm64/);
    assert.match(result.calls, sourcePhpBuildPattern);
    assert.match(result.calls, sourceRunnerBuildPattern);
});


test('intentional manifest expiration and missing manifests fall back safely; network, 403 and provenance errors fail', async () => {
    const env = {MAGELENS_IMAGE_PLATFORM: 'linux/amd64', MAGELENS_RUNNER: 'cypress', MAGELENS_PHP_SERIES: '8.4'};
    const {version} = require(projectFile('package.json'));

    // 404 falls back safely to source build
    assert.deepEqual(await resolve(root, env, async url => {
        assert.equal(url, `${repositoryUrl}/releases/download/v${version}/${manifestFilename}`);
        return {status: 404};
    }), {});

    // manifest.expired === true falls back safely to source build (null prebuilt selections)
    const expiredManifest = {schema: 1, version, expired: true};
    const expiredResult = await resolve(root, env, async () => ({status: 200, ok: true, json: async () => expiredManifest}));
    assert.deepEqual(expiredResult, {php: null, 'runner-cypress': null});

    // Network, authorization (403), malformed manifests and provenance failures reject without silent fallback
    await assert.rejects(resolve(root, env, async () => {throw new Error('Network unavailable');}), /Network/);
    await assert.rejects(resolve(root, env, async () => ({status: 403, ok: false})), /403/);
    await assert.rejects(resolve(root, env, async () => ({status: 200, ok: true, json: async () => ({})})), /manifest/);
    for (const data of [null, {...expiredManifest, version: '0.0.0'}, {...expiredManifest, expired: 'true'}]) {
        await assert.rejects(resolve(root, env, async () => ({status: 200, ok: true, json: async () => data})), /manifest/);
    }
    await assert.rejects(resolve(root, env, async () => ({status: 200, ok: true, json: async () => ({schema: 1, platform: 'linux/amd64', version, images: {php: {inputs: '0'.repeat(64), digest: 'invalid'}}})})), /provenance/);

    // Valid unexpired manifest selects images
    assert.deepEqual(await resolve(root, env, async () => ({status: 200, ok: true, json: async () => candidate()})), select(root, candidate(), 'linux/amd64', 'cypress', '8.4'));
});

test('intentional expiration selects source builds through the installer on both architectures and runners', async t => {
    for (const platform of platforms) for (const runner of ['cypress', 'playwright']) {
        const selected = await resolve(root, {MAGELENS_IMAGE_PLATFORM: platform, MAGELENS_RUNNER: runner}, async () => ({
            status: 200, ok: true, json: async () => ({schema: 1, version: require(projectFile('package.json')).version, expired: true})
        }));
        const {run} = prepareFixture(t);
        const result = run('0', {MAGELENS_RUNNER: runner, MOCK_ARCH: platform}, selected);
        assert.equal(result.status, 0, result.stderr);
        assert.match(result.calls, sourcePhpBuildPattern);
        assert.match(result.calls, sourceRunnerBuildPattern);
        assert.doesNotMatch(result.calls, prebuiltPullPattern);
    }
});

function installationRetirementFixture(t) {
    const {directory, run} = prepareFixture(t);
    for (const file of ['.dockerignore', 'docker', 'bin/image-inputs.cjs']) {
        fs.cpSync(path.join(root, file), path.join(directory, file), {recursive: true});
    }
    fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({version: '2.0.1'}));
    const fixture = retentionFixture();
    const active = fixture.assets[101];
    for (const platform of platforms) for (const kind of kinds) active.platforms[platform][kind].inputs = inputs(directory, kind);
    const files = Object.fromEntries(['manifest', 'registry', 'fixture', 'result'].map(name => [name, path.join(directory, `${name}.json`)]));
    fs.writeFileSync(files.manifest, JSON.stringify({status: 200, manifest: active}));
    fs.writeFileSync(files.registry, JSON.stringify(kinds.flatMap(kind => fixture.inventories[kind].map(image => `${imageRegistry}/${kind}@${image.name}`))));
    fs.writeFileSync(files.fixture, JSON.stringify(fixture));
    return {
        directory, active,
        run: (extra = {}) => run('0', {
            MOCK_MANIFEST_FILE: files.manifest, MOCK_REGISTRY_FILE: files.registry,
            MOCK_RETIREMENT_FIXTURE: files.fixture, MOCK_RETIREMENT_RESULT: files.result,
            MOCK_AFTER_RESOLVE: require.resolve('./release/image-fixtures.cjs'), ...extra
        }),
        retirement: () => JSON.parse(fs.readFileSync(files.result))
    };
}

test('installation paused after resolution recovers after real retirement and image deletion', t => {
    for (const platform of platforms) for (const runner of ['cypress', 'playwright']) {
        const fixture = installationRetirementFixture(t);
        const digest = fixture.active.platforms[platform].php.digest;
        const missingImageError = platform === 'linux/arm64'
            ? `failed to resolve reference "${imageRegistry}/php@${digest}": not found`
            : 'Error response from daemon: manifest unknown';
        const result = fixture.run({MOCK_ARCH: platform, MAGELENS_RUNNER: runner, MOCK_PULL_ERROR: missingImageError});
        assert.equal(result.status, 0, result.stderr);
        const retirement = fixture.retirement();
        for (const kind of ['php', `runner-${runner}`]) {
            assert.equal(retirement.selectedBeforeRetirement[kind].digest, fixture.active.platforms[platform][kind].digest);
        }
        assert.equal(retirement.gracePreserved, true);
        assert.equal(retirement.removed, true);
        assert.equal(retirement.retired.expired, true);
        assert.match(result.calls, /"confirm-expiration"/);
        assert.match(result.calls, sourcePhpBuildPattern);
        assert.match(result.calls, sourceRunnerBuildPattern);
        assert.doesNotMatch(result.calls, /verifyInstalled|"image","inspect"/);
        assert.equal(fs.existsSync(path.join(fixture.directory, '.runtime/compose.images.yaml')), false);
        const lookups = result.calls.split('\n').filter(line => line.startsWith('{')).map(line => JSON.parse(line));
        assert.equal(lookups.length, 2, 'Initial resolution and expiration confirmation must both fetch the canonical manifest');
        for (const lookup of lookups) {
            assert.equal(lookup.lookup, `${repositoryUrl}/releases/download/v2.0.1/${manifestFilename}`);
            assert.equal(lookup.cache, 'no-store');
        }
        assert.ok(result.calls.indexOf('retirement-completed') < result.calls.indexOf('["pull"'));
    }
});

test('a missing selected image requires validated intentional expiration before source fallback', t => {
    for (const confirmation of ['active', 'wrong version', 'malformed', 'provenance', '403', '404', '503', 'network']) {
        const fixture = installationRetirementFixture(t);
        const result = fixture.run({MOCK_CONFIRMATION: confirmation});
        assert.notEqual(result.status, 0, confirmation);
        assert.equal(fixture.retirement().removed, true);
        assert.match(result.calls, /"confirm-expiration"/);
        assert.doesNotMatch(result.calls, /source-php|"build"/);
    }
});

test('registry authorization and network failures remain errors even after intentional retirement', t => {
    for (const error of [
        'unauthorized: authentication required', 'denied', 'forbidden', 'HTTP 403', 'HTTP 401',
        'manifest unknown: unauthorized', 'manifest unknown: HTTP 403',
        'dial tcp: network unavailable', 'TLS handshake timeout'
    ]) {
        const fixture = installationRetirementFixture(t);
        const result = fixture.run({MOCK_PULL_ERROR: error});
        assert.notEqual(result.status, 0, error);
        assert.doesNotMatch(result.calls, /"confirm-expiration"|source-php|"build"/);
    }
});

test('interrupted pulls do not re-fetch manifests or begin source builds', t => {
    for (const status of [130, 143]) {
        const fixture = installationRetirementFixture(t);
        const result = fixture.run({MOCK_PULL_STATUS: String(status)});
        assert.equal(result.status, status);
        assert.doesNotMatch(result.calls, /"confirm-expiration"|source-php|"build"/);
        assert.equal(result.calls.split('\n').filter(line => line.startsWith('["pull"')).length, 1);
    }
});

test('expiration confirmation rejects invalid retirement metadata', async () => {
    const env = {MAGELENS_IMAGE_PLATFORM: 'linux/amd64', MAGELENS_RUNNER: 'cypress', MAGELENS_PHP_SERIES: '8.4'};
    const {version} = require(projectFile('package.json'));
    for (const expiredAt of [undefined, 'not a timestamp', '2026-02-30T00:00:00Z']) {
        await assert.rejects(confirmExpiration(root, env, async () => ({
            status: 200, ok: true,
            json: async () => ({schema: 1, version, expired: true, expirationProtocol, expiredAt})
        })), /retirement time/);
    }
});

test('historical installer with latest-only lookup safely falls back to source build on non-latest releases', async t => {
    const directory = temporary(t);
    for (const file of ['dependencies.yaml', '.dockerignore', 'bin', 'docker']) fs.cpSync(path.join(root, file), path.join(directory, file), {recursive: true});
    fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({version: '1.9.2'}));

    // Historical 1.9.0-1.9.3 installer resolver querying latest
    const historicalResolver = async (dir, request) => {
        const response = await request(`${repositoryUrl}/releases/latest/download/${manifestFilename}`);
        if (!response.ok) return {};
        const manifest = validateManifest(await response.json());
        const pkgVersion = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'))).version;
        if (manifest.version !== pkgVersion) return {};
        return select(dir, manifest, 'linux/amd64', 'cypress', '8.4');
    };

    // When latest release is 1.9.4, historical 1.9.2 installer sees version mismatch and falls back safely
    const latestManifest = withPhp85({schema: 1, platform: 'linux/amd64', version: '1.9.4', images: candidate().images});
    const result = await historicalResolver(directory, async url => {
        assert.equal(url, `${repositoryUrl}/releases/latest/download/${manifestFilename}`);
        return {status: 200, ok: true, json: async () => latestManifest};
    });
    assert.deepEqual(result, {});
});

test('version-specific installer resolves exact release manifest and falls back on expired releases', async t => {
    const env = {MAGELENS_IMAGE_PLATFORM: 'linux/amd64', MAGELENS_RUNNER: 'cypress', MAGELENS_PHP_SERIES: '8.4'};
    const directory = temporary(t);
    for (const file of ['dependencies.yaml', '.dockerignore', 'bin', 'docker']) fs.cpSync(path.join(root, file), path.join(directory, file), {recursive: true});
    fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({version: '1.9.4'}));

    // Active version-specific manifest resolves image digests
    const activeManifest = {schema: 1, platform: 'linux/amd64', version: '1.9.4', images: Object.fromEntries(kinds.map(kind =>
        [kind, {inputs: inputs(directory, kind), digest: 'sha256:' + 'b'.repeat(64)}]))};
    let requestedUrl;
    const activeResult = await resolve(directory, env, async url => {
        requestedUrl = url;
        return {status: 200, ok: true, json: async () => activeManifest};
    });
    assert.equal(requestedUrl, `${repositoryUrl}/releases/download/v1.9.4/${manifestFilename}`);
    assert.equal(activeResult.php.image, `${imageRegistry}/php@${activeManifest.images.php.digest}`);

    // Expired version-specific manifest falls back safely to source build
    const expiredResult = await resolve(directory, env, async () => ({
        status: 200, ok: true, json: async () => ({schema: 1, version: '1.9.4', expired: true})
    }));
    assert.deepEqual(expiredResult, {php: null, 'runner-cypress': null});
});

test('multi-platform releases select native digests for both runners and retain provenance checks', () => {
    const legacy = candidate();
    const manifest = {schema: 1, platform: legacy.platform, images: legacy.images, version: legacy.version, platforms: {
        'linux/amd64': legacy.images,
        'linux/arm64': Object.fromEntries(kinds.map(kind => [kind, {...legacy.images[kind], digest: 'sha256:' + 'c'.repeat(64)}]))
    }};
    for (const platform of platforms) for (const runner of ['cypress', 'playwright']) {
        for (const entry of Object.values(select(root, manifest, platform, runner, '8.4'))) {
            assert.equal(entry.digest, manifest.platforms[platform].php.digest);
        }
    }
    assert.deepEqual(Object.values(select(root, manifest, 'linux/ppc64le', 'cypress', '8.4')), [null, null]);
    manifest.platforms['linux/arm64'].php.inputs = '0'.repeat(64);
    assert.equal(select(root, manifest, 'linux/arm64', 'cypress', '8.4').php, null);
    assert.ok(select(root, manifest, 'linux/amd64', 'cypress', '8.4').php);
    const mismatched = JSON.parse(JSON.stringify(manifest));
    mismatched.images.php.digest = 'sha256:' + 'd'.repeat(64);
    assert.throws(() => validateManifest(mismatched), /legacy image provenance/);
    delete manifest.platforms['linux/arm64'];
    assert.throws(() => validateManifest(manifest), /platforms/);
});
test('installer pulls the saved PHP variant on Apple Silicon', t => {
    const {directory, run} = prepareFixture(t);
    for (const file of ['.dockerignore', 'docker', 'bin/image-inputs.cjs', 'package.json']) {
        fs.cpSync(path.join(root, file), path.join(directory, file), {recursive: true});
    }
    const manifest = withPhp85(candidate());
    for (const entries of Object.values(manifest.platforms)) {
        for (const kind of [...kinds, 'php-8.5']) entries[kind].inputs = inputs(directory, kind);
    }
    const manifestFile = path.join(directory, 'release.json');
    fs.writeFileSync(manifestFile, JSON.stringify({status: 200, manifest}));
    for (const [series, kind] of [['8.4', 'php'], ['8.5', 'php-8.5']]) {
        const result = run('0', {MOCK_ARCH: 'linux/aarch64', MOCK_MANIFEST_FILE: manifestFile}, {}, series);
        assert.equal(result.status, 0, result.stderr);
        const image = `${imageRegistry}/php@${manifest.platforms['linux/arm64'][kind].digest}`;
        assert.match(result.calls, /MAGELENS_IMAGE_PLATFORM=linux\/arm64/);
        assert.ok(result.calls.includes(JSON.stringify(['pull', image])));
        assert.doesNotMatch(result.calls, /source-php/);
        assert.ok(fs.readFileSync(path.join(directory, '.runtime/compose.images.yaml'), 'utf8').includes(image));
    }
});
