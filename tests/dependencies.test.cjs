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
const {runnerVersions} = require('@magelens/core/browser-runner/v1');
const {syncDependencies, stageCore} = require(projectFile('bin/sync-dependencies.cjs'));
const {verifyInstalledDependencies} = require('./verify-e2e.cjs');
const root = projectFile();
const yaml = fs.readFileSync(path.join(root, 'dependencies.yaml'), 'utf8');
const configured = key => yaml.match(new RegExp(`^${key}: \"([^\"]+)\"`, 'm'))[1];
const phpVersion = configured('PHP_IMAGE').match(/^php:([0-9]+\.[0-9]+\.[0-9]+)-/)[1];
const phpBase = (version = phpVersion, upstream = configured('MARKSHUST_DOCKER_MAGENTO_VERSION')) => `magelens-php-base:${version}-markshust${upstream}`;
const composerInstall = 'RUN curl -sS https://getcomposer.org/installer | php -- --version=2.9.8 --install-dir=/usr/local/bin --filename=composer';
const browserVersions = {
    ISTANBUL_LIB_REPORT_VERSION: '3.0.1',
    ISTANBUL_REPORTS_VERSION: '3.2.0',
    TEMPLATE_COVERAGE_VERSION: '1.5.2',
    ISTANBUL_LIB_COVERAGE_VERSION: '3.2.3',
    ISTANBUL_LIB_INSTRUMENT_VERSION: '6.0.4', NYC_VERSION: '18.0.1', HTML_VALIDATE_VERSION: '11.21.0',
    MUSTACHE_VERSION: '4.2.0', CORE_REVISION: configured('CORE_REVISION'), CORE_VERSION: configured('CORE_VERSION'), CORE_SHA512: configured('CORE_SHA512')
};
const browserPackages = {
    ISTANBUL_LIB_REPORT_VERSION: 'istanbul-lib-report',
    ISTANBUL_REPORTS_VERSION: 'istanbul-reports',
    PLAYWRIGHT_VERSION: '@playwright/test',
    CYPRESS_VERSION: 'cypress', TEMPLATE_COVERAGE_VERSION: '@magelens/magento-template-coverage',
    CYPRESS_CODE_COVERAGE_VERSION: '@cypress/code-coverage', ISTANBUL_LIB_COVERAGE_VERSION: 'istanbul-lib-coverage',
    ISTANBUL_LIB_INSTRUMENT_VERSION: 'istanbul-lib-instrument', NYC_VERSION: 'nyc', HTML_VALIDATE_VERSION: 'html-validate',
    MUSTACHE_VERSION: 'mustache', CORE_VERSION: '@magelens/core'
};
const manifestPin = (key, version) => {
    if (runnerVersions[browserPackages[key]]) return '*';
    if (key === 'CORE_VERSION') return 'https://codeload.github.com/MageLens/Core/tar.gz/' +
        (version === configured('CORE_VERSION') ? configured('CORE_REVISION') : 'refs/tags/v' + version);
    return version;
};
const lockedPin = (pin, name) => {
    if (pin === '*') return {version: runnerVersions[name]};
    if (pin.startsWith('https://codeload.github.com/')) {
        return {peerDependencies: runnerVersions, resolved: pin, version: pin.endsWith(configured('CORE_REVISION')) ? configured('CORE_VERSION') : pin.split('/').at(-1).slice(1), integrity: 'sha512-' + Buffer.from(configured('CORE_SHA512'), 'hex').toString('base64')};
    }
    if (pin.startsWith('npm:')) {
        const separator = pin.lastIndexOf('@');
        return {name: pin.slice(4, separator), version: pin.slice(separator + 1)};
    }
    return {version: pin};
};
const select = (content, values) => Object.entries(values).reduce((text, [key, value]) =>
    text.replace(new RegExp(`^${key}:.*$`, 'm'), `${key}: \"${value}\"`), content);

function checkDependencyContext(directory, runner) {
    const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'package.json')));
    const lock = JSON.parse(fs.readFileSync(path.join(directory, 'package-lock.json')));
    assert.equal(lock.version, manifest.version, 'Release versions must match');
    assert.equal(lock.packages[''].version, manifest.version, 'Root package versions must match');
    const selected = Object.entries(browserPackages).filter(([key]) => {
        if (runner === 'contributor') return true;
        if (runner === 'cypress') return key !== 'PLAYWRIGHT_VERSION';
        return !['CYPRESS_VERSION', 'CYPRESS_CODE_COVERAGE_VERSION'].includes(key);
    });
    assert.deepEqual(Object.keys(manifest.devDependencies).sort(), selected.map(([, name]) => name).sort());
    assert.deepEqual(lock.packages[''].devDependencies, manifest.devDependencies);
    for (const [key, name] of selected) {
        const local = key === 'TEMPLATE_COVERAGE_VERSION' && manifest.devDependencies[name] === 'file:.runtime/template-coverage.tgz';
        const expected = local ? manifest.devDependencies[name] : manifestPin(key, runnerVersions[name] ?? configured(key));
        assert.equal(manifest.devDependencies[name], expected, name);
        const entry = lock.packages[`node_modules/${name}`];
        if (key === 'CORE_VERSION') {
            assert.equal(entry.resolved, expected);
            assert.equal(entry.version, configured(key));
            assert.equal(entry.integrity, 'sha512-' + Buffer.from(configured('CORE_SHA512'), 'hex').toString('base64'));
            for (const [runner, version] of Object.entries(runnerVersions)) assert.equal(entry.peerDependencies[runner], version);
        } else if (runnerVersions[name]) {
            assert.equal(entry.version, runnerVersions[name]);
        } else if (local) {
            assert.ok(fs.existsSync(path.join(directory, '.runtime/template-coverage.tgz')));
        } else {
            assert.equal(entry.version, expected, name);
        }
    }
    return {manifest, lock};
}
function checkContributorDependencies(contributorRoot, runtimeRoot, runner) {
    const contributor = checkDependencyContext(contributorRoot, 'contributor');
    const runtime = checkDependencyContext(runtimeRoot, runner);
    const runnerPackages = new Set(['cypress', '@cypress/code-coverage', '@playwright/test']);
    for (const [name, version] of Object.entries(contributor.manifest.devDependencies)) {
        if (runnerPackages.has(name)) continue;
        assert.equal(version, runtime.manifest.devDependencies[name], name);
        if (version.startsWith('file:') || name === '@magelens/core') {
            const locked = contributor.lock.packages[`node_modules/${name}`];
            const other = runtime.lock.packages[`node_modules/${name}`];
            assert.equal(locked.version, other.version, name);
            assert.equal(locked.integrity, other.integrity, name);
        }
    }
}
const runtimeRunner = () => process.env.MAGELENS_RUNNER || (JSON.parse(fs.readFileSync(path.join(root, 'package.json'))).devDependencies['@playwright/test'] ? 'playwright' : 'cypress');
test('committed browser dependencies and locks match the central version settings', () => {
    checkDependencyContext(root, runtimeRunner());
});
test('contributor tooling and the selected runtime validate their own runner and shared pins', () => {
    const contributorRoot = path.resolve(__dirname, '..');
    if (contributorRoot === root) return; // E2E runs in a standalone copy.
    checkContributorDependencies(contributorRoot, root, runtimeRunner());
});
test('Dependabot leaves the runner and coverage adapter versions to Core in both npm projects', () => {
    if (path.resolve(__dirname, '..') === root) return; // Standalone installations omit repository workflows.
    const {load} = require('js-yaml');
    const config = load(fs.readFileSync(path.resolve(__dirname, '../.github/dependabot.yml'), 'utf8'));
    const npm = config.updates.filter(update => update['package-ecosystem'] === 'npm');
    assert.deepEqual(npm.map(update => update.directory).sort(), ['/', '/compose']);
    for (const update of npm) {
        for (const name of [...Object.keys(runnerVersions), 'playwright', 'playwright-core']) {
            assert.ok(update.ignore.some(rule => rule['dependency-name'] === name), update.directory + ' ' + name);
        }
    }
});

test('E2E verifies installed versions and the identities of pinned tarballs and aliases', t => {
    const directory = workspace(t);
    const dependencies = {
        'cypress': '*',
        '@cypress/code-coverage': '*',
        '@playwright/test': '*',
        'html-validate': '11.24.0',
        '@magelens/core': manifestPin('CORE_VERSION', '0.1.0'),
        'fixture-alias': 'npm:globby@11.1.0',
        '@magelens/magento-template-coverage': 'file:.runtime/template-coverage.tgz',
    };
    const packages = {'': {devDependencies: dependencies}};
    fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({devDependencies: dependencies}));
    for (const [name, entry] of Object.entries({
        'cypress': {version: runnerVersions.cypress},
        '@cypress/code-coverage': {version: runnerVersions['@cypress/code-coverage']},
        '@playwright/test': {version: runnerVersions['@playwright/test']},
        'html-validate': {version: dependencies['html-validate']},
        '@magelens/core': lockedPin(dependencies['@magelens/core']),
        'fixture-alias': lockedPin(dependencies['fixture-alias']),
        '@magelens/magento-template-coverage': {version: '2.1.5', resolved: dependencies['@magelens/magento-template-coverage']},
    })) {
        const key = `node_modules/${name}`;
        packages[key] = entry;
        fs.mkdirSync(path.join(directory, key), {recursive: true});
        fs.writeFileSync(path.join(directory, key, 'package.json'), JSON.stringify({name: entry.name ?? name, version: entry.version}));
    }
    const lockPath = path.join(directory, 'package-lock.json');
    fs.writeFileSync(lockPath, JSON.stringify({packages}));
    assert.doesNotThrow(() => verifyInstalledDependencies(directory));

    for (const [name, version] of Object.entries(runnerVersions)) {
        const entry = packages['node_modules/' + name];
        entry.version = '0.0.0';
        fs.writeFileSync(lockPath, JSON.stringify({packages}));
        assert.throws(() => verifyInstalledDependencies(directory), /Locked dependency differs/);
        entry.version = version;
    }
    fs.writeFileSync(lockPath, JSON.stringify({packages}));

    const alias = 'node_modules/fixture-alias';
    const installedAlias = path.join(directory, alias, 'package.json');
    fs.writeFileSync(installedAlias, JSON.stringify({name: 'wrong-package', version: '11.1.0'}));
    assert.throws(() => verifyInstalledDependencies(directory), /Installed package name differs: fixture-alias/);
    fs.writeFileSync(installedAlias, JSON.stringify({name: 'globby', version: '11.1.0'}));
    packages[alias].name = 'wrong-package';
    fs.writeFileSync(lockPath, JSON.stringify({packages}));
    assert.throws(() => verifyInstalledDependencies(directory), /Locked dependency differs: fixture-alias/);
    packages[alias].name = 'globby';

    const core = packages['node_modules/@magelens/core'];
    core.resolved = manifestPin('CORE_VERSION', '0.0.9');
    fs.writeFileSync(lockPath, JSON.stringify({packages}));
    assert.throws(() => verifyInstalledDependencies(directory), /Locked dependency differs: @magelens\/core/);

    core.resolved = dependencies['@magelens/core'];
    core.version = '0.0.9';
    fs.writeFileSync(lockPath, JSON.stringify({packages}));
    assert.throws(() => verifyInstalledDependencies(directory), /Installed version differs: @magelens\/core/);
});
for (const runner of ['cypress', 'playwright']) {
    test(`contributor checks accept a synchronized ${runner} runtime and reject stale shared pins`, t => {
        const directory = workspace(t);
        const pins = Object.fromEntries(Object.entries(browserPackages).map(([key, name]) => [key, runnerVersions[name] ?? configured(key)]));
        const fixture = {
            name: 'dependency-context-fixture',
            version: '1.0.0',
            devDependencies: Object.fromEntries(Object.entries(browserPackages).map(([key, name]) => [name, manifestPin(key, pins[key])]))
        };
        const writeLock = (context, {version, devDependencies}) => {
            fs.writeFileSync(path.join(context, 'package-lock.json'), JSON.stringify({version, lockfileVersion: 3, packages: {
                '': {version, devDependencies},
                ...Object.fromEntries(Object.entries(devDependencies).map(([name, pin]) => ['node_modules/' + name, lockedPin(pin, name)]))
            }}));
        };
        const createContext = name => {
            const context = path.join(directory, name);
            fs.mkdirSync(context);
            fs.writeFileSync(path.join(context, 'package.json'), JSON.stringify(fixture));
            writeLock(context, fixture);
            return context;
        };
        const contributor = createContext('contributor');
        const runtime = createContext('runtime');
        syncDependencies(runtime, {...pins, CORE_REVISION: configured('CORE_REVISION'), CORE_SHA512: configured('CORE_SHA512'), MAGELENS_RUNNER: runner}, (_command, _args, {cwd}) => {
            writeLock(cwd, JSON.parse(fs.readFileSync(path.join(cwd, 'package.json'))));
        });
        checkContributorDependencies(contributor, runtime, runner);
        assert.throws(() => checkDependencyContext(runtime, runner === 'cypress' ? 'playwright' : 'cypress'));
        const manifestFile = path.join(runtime, 'package.json');
        const manifest = JSON.parse(fs.readFileSync(manifestFile));
        manifest.devDependencies['istanbul-lib-coverage'] = '0.0.0';
        fs.writeFileSync(manifestFile, JSON.stringify(manifest));
        assert.throws(() => checkContributorDependencies(contributor, runtime, runner));
    });
}

function workspace(t) {
    const temporary = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'magelens-test-')));
    t.after(() => fs.rmSync(temporary, {recursive: true, force: true}));
    return temporary;
}

function parse(file, env = {}) {
    return spawnSync('bash', ['-eu', '-c',
        'source "$1"; load_dependencies "$2"; printf "%s\\n" "$MAGENTO_VERSION" "$MAGEOS_VERSION" "$MARKSHUST_DOCKER_MAGENTO_VERSION" "$RUNNER_IMAGE" "$PHP_IMAGE" "$PHP_VERSION"',
        'test', path.join(root, 'bin/dependencies'), file], {encoding: 'utf8', env: {...process.env, ...env}});
}

test('dependency YAML overrides stale environment variables and accepts comments, quotes and CRLF', t => {
    const file = path.join(workspace(t), 'dependencies.yaml');
    fs.writeFileSync(file, yaml.replaceAll('"', "'").replaceAll('\n', '\r\n'));
    const result = parse(file, {MAGENTO_VERSION: '0.0.0', MAGEOS_VERSION: '0.0.0', PHP_IMAGE: 'php:0.0.0-fpm-bookworm', PHP_VERSION: '0.0.0'});
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, [...['MAGENTO_VERSION', 'MAGEOS_VERSION', 'MARKSHUST_DOCKER_MAGENTO_VERSION', 'RUNNER_IMAGE', 'PHP_IMAGE'].map(configured), phpVersion].join('\n') + '\n');
});

test('PHP image pins require the selected series, exact patch version and official Bookworm base', t => {
    const file = path.join(workspace(t), 'dependencies.yaml');
    for (const [key, version] of [['PHP_IMAGE', '8.5.13'], ['PHP_IMAGE_84', '8.4.28']]) {
        for (const suffix of ['', `@sha256:${'a'.repeat(64)}`]) {
            fs.writeFileSync(file, select(yaml, {[key]: `php:${version}-fpm-bookworm${suffix}`}));
            const result = parse(file);
            assert.equal(result.status, 0, result.stderr);
        }
        for (const image of ['php:latest', 'php:8.5-fpm-bookworm', 'php:8.5.13-fpm-alpine', 'php:8.5.13-cli-bookworm',
            'example/php:8.5.13-fpm-bookworm', 'php:8.5.13-fpm-bookworm@sha256:1234',
            key === 'PHP_IMAGE' ? 'php:8.4.28-fpm-bookworm' : 'php:8.5.13-fpm-bookworm']) {
            fs.writeFileSync(file, select(yaml, {[key]: image}));
            const result = parse(file);
            assert.notEqual(result.status, 0, image);
            assert.ok(result.stderr.includes(key));
        }
    }
});

test('dependency YAML rejects missing, duplicate, unknown and unsafe values', t => {
    const file = path.join(workspace(t), 'dependencies.yaml');
    for (const content of [
        yaml.replace(/^OPENTELEMETRY_VERSION:.*\n/m, ''),
        yaml.replace(/^COMPOSER_VERSION:.*\n/m, ''),
        select(yaml, {COMPOSER_VERSION: 'latest'}),
        yaml + 'OPENTELEMETRY_VERSION: "1.2.3"\n',
        yaml + 'TYPO_VERSION: "1.2.3"\n',
        select(yaml, {MAGENTO_VERSION: '$(touch /tmp/magelens-must-not-execute)'}),
        yaml + 'CYPRESS_VERSION: "1.0.0"\n',
        yaml + 'CYPRESS_CODE_COVERAGE_VERSION: "1.0.0"\n',
        select(yaml, {CHROME_VERSION: 'latest'}),
        select(yaml, {CHROME_VERSION: '156.0.8078'}),
        select(yaml, {CHROME_LINUX_X64_SHA256: '1234'}),
        select(yaml, {OPENTELEMETRY_SHA256: '1234'}),
        yaml.replace(/^OPENTELEMETRY_SHA256:.*\n/m, ''),
        yaml.replace(/^CHROME_LINUX_ARM64_SHA256:.*\n/m, ''),
        yaml.replace(/^MAGEOS_VERSION:.*\n/m, ''),
        yaml.replace(/^PHP_IMAGE:.*\n/m, ''),
        yaml.replace(/^PHP_IMAGE_84:.*\n/m, ''),
        select(yaml, {MAGEOS_VERSION: '^2.3.0'}),
        ...Object.keys(browserVersions).flatMap(key => [
            yaml.replace(new RegExp(`^${key}:.*\\n`, 'm'), ''),
            select(yaml, {[key]: '^1.0.0'})
        ]),
        yaml + 'PLAYWRIGHT_VERSION: "1.0.0"\n',
        yaml.replace(/^NYC_VERSION:.*$/m, 'NYC_VERSION: 1.0.0')
    ]) {
        fs.writeFileSync(file, content);
        const result = parse(file);
        assert.notEqual(result.status, 0, content);
        assert.ok(result.stderr.includes('dependencies.yaml'));
    }
});

test('PHP base rebuild pins PHP and Composer and rejects incompatible upstream recipes', t => {
    const directory = workspace(t);
    for (const file of ['bin/common', 'bin/dependencies', 'bin/build-php-image']) {
        fs.mkdirSync(path.dirname(path.join(directory, file)), {recursive: true});
        fs.copyFileSync(path.join(root, file), path.join(directory, file));
    }
    const image = `php:8.4.27-fpm-bookworm@sha256:${'b'.repeat(64)}`;
    fs.writeFileSync(path.join(directory, 'dependencies.yaml'), select(yaml, {PHP_IMAGE_84: image}));
    const context = path.join(directory, '.runtime/docker-magento/images/php/8.4');
    fs.mkdirSync(context, {recursive: true});
    const recipe = path.join(context, 'Dockerfile');
    const original = Buffer.from('FROM php:8.4-fpm-bookworm AS base\n# Magento extensions and configuration\nRUN docker-php-ext-install bcmath intl pdo_mysql\nCOPY conf/php.ini /usr/local/etc/php/conf.d/zz-magento.ini\n' + composerInstall + '\nFROM base AS test\nRUN php --version\n');
    fs.writeFileSync(recipe, original);
    const commands = path.join(directory, 'commands');
    fs.mkdirSync(commands);
    const log = path.join(directory, 'docker.jsonl');
    fs.writeFileSync(path.join(commands, 'docker'), `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({args, recipe: fs.readFileSync(args[args.indexOf('--file') + 1], 'utf8')}) + '\\n');
`, {mode: 0o755});
    const run = () => spawnSync('bash', ['bin/build-php-image', '8.4'], {
        cwd: directory, encoding: 'utf8', env: {...process.env, PATH: `${commands}:${process.env.PATH}`}
    });
    const result = run();
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(fs.readFileSync(recipe), original, 'Never change the pinned upstream recipe');
    const calls = fs.readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].recipe, original.toString()
        .replace('FROM php:8.4-fpm-bookworm AS base', `FROM ${image} AS base`)
        .replace('--version=2.9.8', `--version=${configured('COMPOSER_VERSION')}`)
        .replace('COPY conf/php.ini ', 'COPY --chmod=0644 conf/php.ini '),
        'Preserve upstream extensions, configuration and later build stages');
    assert.equal(calls[0].args.at(-1), context, 'Build with the upstream context for its configuration files');
    for (const content of [
        null,
        original.toString().replace('php:8.4-fpm-bookworm', 'php:8.5-fpm-bookworm'),
        original.toString().replace('php:8.4-fpm-bookworm', 'php:8.4-fpm-alpine'),
        `${original}FROM php:8.4-fpm-bookworm AS base\n`
    ]) {
        if (content === null) fs.rmSync(recipe);
        else fs.writeFileSync(recipe, content);
        const rejected = run();
        assert.notEqual(rejected.status, 0, 'Reject a missing or incompatible recipe');
        assert.match(rejected.stderr, /no compatible PHP 8\.4 Bookworm base recipe/);
        assert.equal(fs.readFileSync(log, 'utf8').trim().split('\n').length, 1, 'Reject before Docker runs');
        if (content !== null) assert.equal(fs.readFileSync(recipe, 'utf8'), content);
    }
    for (const content of [original.toString().replace(composerInstall, ''), `${original}${composerInstall}\n`]) {
        fs.writeFileSync(recipe, content);
        const rejected = run();
        assert.notEqual(rejected.status, 0, 'Reject missing or duplicate Composer installations');
        assert.match(rejected.stderr, /Unsupported upstream Composer installation recipe/);
        assert.equal(fs.readFileSync(log, 'utf8').trim().split('\n').length, 1, 'Reject before Docker runs');
        assert.equal(fs.readFileSync(recipe, 'utf8'), content, 'Never change the pinned upstream recipe');
    }
});

function manifests(directory, version = '1.0.0') {
    const dependencies = {...Object.fromEntries(Object.values(browserPackages).map(name => [name, version])), unrelated: '3.0.0'};
    fs.writeFileSync(path.join(directory, 'package.json'), JSON.stringify({name: 'fixture', devDependencies: dependencies, nyc: {include: ['keep']}}));
    fs.writeFileSync(path.join(directory, 'package-lock.json'), JSON.stringify({lockfileVersion: 3, packages: {
        '': {devDependencies: dependencies},
        ...Object.fromEntries(Object.entries(dependencies).map(([name, version]) => [`node_modules/${name}`, lockedPin(version)]))
    }}));
}

for (const contributor of [false, true]) {
test(`${contributor ? 'contributor' : 'runtime'} dependency synchronization preserves its runners and other settings`, t => {
    const directory = workspace(t);
    manifests(directory);
    let resolutions = 0;
    const resolve = (command, args, options) => {
        resolutions++;
        assert.equal(command, 'npm');
        assert.deepEqual(args, ['install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund']);
        assert.notEqual(options.cwd, directory);
        const manifest = JSON.parse(fs.readFileSync(path.join(options.cwd, 'package.json')));
        const lock = {lockfileVersion: 3, packages: {'': {devDependencies: manifest.devDependencies}}};
        for (const [name, version] of Object.entries(manifest.devDependencies)) lock.packages[`node_modules/${name}`] = lockedPin(version, name);
        fs.writeFileSync(path.join(options.cwd, 'package-lock.json'), JSON.stringify(lock));
    };
    const selected = browserVersions;
    const runnerPeers = runnerVersions;
    assert.equal(syncDependencies(directory, selected, resolve, {contributor, runnerPeers}), true);
    const result = JSON.parse(fs.readFileSync(path.join(directory, 'package.json')));
    for (const [key, name] of Object.entries(browserPackages)) assert.equal(result.devDependencies[name], !contributor && key === 'PLAYWRIGHT_VERSION' ? undefined : manifestPin(key, selected[key]));
    assert.equal(result.devDependencies.unrelated, '3.0.0');
    assert.deepEqual(result.nyc, {include: ['keep']});
    assert.equal(syncDependencies(directory, selected, resolve, {contributor, runnerPeers}), false);
    assert.equal(resolutions, 1, 'An unchanged rerun must not resolve dependencies again');

    const installedLock = JSON.parse(fs.readFileSync(path.join(directory, 'package-lock.json')));
    const changedArchive = {...selected, CORE_SHA512: 'ff'.repeat(64)};
    assert.throws(() => syncDependencies(directory, changedArchive, resolve, {contributor, runnerPeers}), /npm did not resolve the configured @magelens\/core/);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(directory, 'package-lock.json'))), installedLock);
});
}

test('failed dependency resolution preserves the working manifest and lock', t => {
    const directory = workspace(t);
    manifests(directory);
    const files = ['package.json', 'package-lock.json'];
    const original = files.map(file => fs.readFileSync(path.join(directory, file), 'utf8'));
    assert.throws(() => syncDependencies(directory,
        browserVersions,
        () => { throw new Error('Registry unavailable'); }, {runnerPeers: runnerVersions}), /Registry unavailable/);
    assert.deepEqual(files.map(file => fs.readFileSync(path.join(directory, file), 'utf8')), original);
});

for (const platform of ['magento', 'mageos']) {
for (const [theme, runner] of [['luma', 'cypress'], ['hyva', 'cypress'], ['luma', 'playwright'], ['hyva', 'playwright']]) {
for (const containerOnly of [false, true]) {
const checkDemo = platform === 'mageos' && theme === 'luma' && containerOnly;
for (const [demo, debug] of checkDemo ? [[false, true], [true, false], [true, true]] : [[false, containerOnly]]) {
test(`installer selects ${platform}/${theme}/${runner}${demo ? ' demo' : ''} in ${debug ? 'Debug' : 'Fast'} mode with ${containerOnly ? 'container-only' : 'host'} HTTPS`, t => {
    const directory = workspace(t);
    for (const file of ['install.sh', 'bin/install', 'bin/common', 'bin/compose-project', 'bin/dependencies', 'bin/build-php-image', 'bin/prepare-images', 'bin/sync-runner-dependencies', 'bin/expose-tools', 'bin/production-deploy']) {
        fs.mkdirSync(path.dirname(path.join(directory, file)), {recursive: true});
        fs.copyFileSync(path.join(root, file), path.join(directory, file));
    }
    const phpSeries = containerOnly ? '8.4' : '8.5';
    const selectedPhp = containerOnly ? '8.4.27' : phpVersion;
    fs.writeFileSync(path.join(directory, 'dependencies.yaml'), select(yaml, {MARKSHUST_DOCKER_MAGENTO_VERSION: '54.0.0', MAGENTO_VERSION: '2.4.9',
        PHP_IMAGE_84: 'php:8.4.27-fpm-bookworm', ...browserVersions,
        RUNNER_IMAGE: 'cypress/base:24.16.0'}));
    const recipe = path.join(directory, '.runtime/docker-magento/images/php', phpSeries);
    fs.mkdirSync(recipe, {recursive: true});
    fs.writeFileSync(path.join(recipe, 'Dockerfile'), `FROM php:${phpSeries}-fpm-bookworm AS base\nRUN true\n` + composerInstall + '\nFROM base AS test\nRUN true\n');
    for (const child of ['bin', 'lib', 'env']) fs.mkdirSync(path.join(directory, '.runtime/docker-magento/compose', child), {recursive: true});
    fs.writeFileSync(path.join(directory, '.runtime/docker-magento/compose/bin/status'), '#!/bin/sh\n');
    // Keep the upstream entry points in the installer contract; Docker is mocked below.
    fs.writeFileSync(path.join(directory, '.runtime/docker-magento/compose/bin/setup-composer-auth'), '#!/bin/sh\nexec docker upstream-composer-auth\n');
    fs.writeFileSync(path.join(directory, '.runtime/docker-magento/compose/bin/setup-ssl'), '#!/bin/sh\nexec docker upstream-domain "$@"\n');
    fs.writeFileSync(path.join(directory, '.runtime/docker-magento/compose/bin/clinotty'), '#!/bin/sh\nexec docker compose exec -T phpfpm "$@"\n');
    fs.writeFileSync(path.join(directory, '.runtime/docker-magento/compose/env/local.env'), 'TEST=1\n');
    fs.writeFileSync(path.join(directory, '.runtime/compose.runner.yaml'), 'services:\n  app:\n    ports: !override []\n');
    const commands = path.join(directory, 'commands');
    fs.mkdirSync(commands);
    const log = path.join(directory, 'commands.jsonl');
    const script = `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({command: require('node:path').basename(process.argv[1]), args,
    magento: process.env.MAGENTO_VERSION, core: process.env.CORE_VERSION, phpVersion: process.env.PHP_VERSION,
    platform: process.env.MAGELENS_PLATFORM, platformVersion: process.env.MAGELENS_PLATFORM_VERSION,
    templates: process.env.TEMPLATE_COVERAGE_VERSION,
    browserVersions: Object.fromEntries(${JSON.stringify(Object.keys(browserVersions))}.map(key => [key, process.env[key]])),
    project: process.env.COMPOSE_PROJECT_NAME,
    theme: process.env.MAGELENS_THEME, runner: process.env.MAGELENS_RUNNER, php: process.env.MAGELENS_PHP_IMAGE}) + '\\n');
if (args[0] === 'volume' && args[1] === 'inspect') console.log(fs.realpathSync(process.cwd()));
if (args.includes('version')) console.log('2.24.4');
if (args.includes('--print')) console.log('https://shop.magelens.test/');
if (args.includes('--print-viewer')) console.log('https://shop.magelens.test:6080/');
if (args.at(-1) === '/application/docker/php/xml-compiled-provenance.php') console.log('a'.repeat(64));
`;
    for (const command of ['docker', 'git', 'sudo']) fs.writeFileSync(path.join(commands, command), script, {mode: 0o755});
    const project = containerOnly ? `client-${platform}-${theme}-${runner}` : 'magelens';
    fs.writeFileSync(path.join(directory, 'bin/install-demo'), 'install_demo() { :; }\nrecord_demo_revisions() { :; }\n');
    fs.writeFileSync(path.join(directory, 'bin/run-coverage'), `#!/bin/bash
set -eu
test -f .runtime/installed
mkdir .runtime/workflow.lock
trap 'rmdir .runtime/workflow.lock' EXIT
echo "$MAGELENS_RUNNER" >> coverage-calls
exit "$REPORT_EXIT"
`, {mode: 0o755});
    const expected = demo && runner === 'playwright' ? 23 : 0;
    const result = spawnSync('bash', ['install.sh', ...(demo ? ['--demo'] : []), ...(debug ? ['--debug'] : []), ...(platform === 'magento' ? ['--magento'] : demo ? [] : ['--mageos']), ...(theme === 'hyva' ? ['--hyva'] : []), ...(runner === 'playwright' ? ['--playwright'] : []), ...(containerOnly ? ['--container-only', '--project-name', project, '--php', phpSeries] : []), 'shop.magelens.test'],
        {cwd: directory, env: {...process.env, COMPOSE_PROJECT_NAME: '', REPORT_EXIT: String(expected), PATH: `${commands}:${process.env.PATH}`}, encoding: 'utf8'});
    assert.equal(result.status, expected, result.stderr);
    const coverageCalls = path.join(directory, 'coverage-calls');
    if (demo) {
        assert.equal(fs.readFileSync(coverageCalls, 'utf8'), runner + '\n');
        assert.match(result.stdout, /Installing Mage-OS Blog and sample tests/);
        assert.match(fs.readFileSync(log, 'utf8'), /"config:set","mageos_blog\/general\/enabled","1"/);
        assert.doesNotMatch(result.stdout, /Prepare sample data|Run \.\/bin\/run-coverage/);
    } else assert.equal(fs.existsSync(coverageCalls), false);
    assert.equal(fs.existsSync(path.join(directory, '.runtime/workflow.lock')), false);
    const calls = fs.readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse);
    assert.ok(calls.filter(call => call.command === 'docker' && call.args[0] === 'compose' && !call.args.includes('version')).every(call => call.project === project));
    assert.equal(fs.readFileSync(path.join(directory, '.runtime/compose-project-name'), 'utf8'), project + '\n');
    assert.match(fs.readFileSync(path.join(directory, '.env'), 'utf8'), new RegExp(`^COMPOSE_PROJECT_NAME=${project}$`, 'm'));
    assert.ok(calls.some(call => call.command === 'git' && call.args.includes('refs/tags/54.0.0')));
    const sync = calls.find(call => call.args.includes('bin/sync-dependencies.cjs'));
    const bootstrapImage = runner === 'cypress' ? 'cypress/base:24.16.0' : configured('PLAYWRIGHT_RUNNER_IMAGE');
    const bootstrapPull = calls.find(call => call.command === 'docker' && call.args[0] === 'pull' && call.args[1] === bootstrapImage);
    assert.ok(bootstrapPull && calls.indexOf(bootstrapPull) < calls.indexOf(sync), 'Refresh the selected bootstrap image before synchronizing dependencies');
    assert.ok(sync.args.includes('--interactive'), 'Pass the cached Core archive over stdin');
    assert.ok(sync.args.includes(bootstrapImage), 'Bootstrap must use the selected runner base');
    assert.equal(sync.args[sync.args.indexOf('--pull') + 1], 'never', 'Dependency synchronization must use the successfully pulled image');
    assert.ok(!sync.args.includes('CYPRESS_VERSION'), 'Core alone pins Cypress');
    assert.ok(!sync.args.includes('CYPRESS_CODE_COVERAGE_VERSION'), 'Core alone pins Cypress coverage');
    assert.ok(!sync.args.includes('PLAYWRIGHT_VERSION'), 'Core alone pins Playwright');
    assert.equal(sync.templates, '1.5.2');
    assert.deepEqual(sync.browserVersions, browserVersions);
    for (const key of Object.keys(browserVersions)) assert.ok(sync.args.includes(key), `Container must receive ${key}`);
    const baseBuild = calls.find(call => call.command === 'docker' && call.args[0] === 'build');
    assert.ok(baseBuild, 'Build the patched official PHP base with the upstream recipe');
    assert.ok(baseBuild.args.includes('--pull'));
    assert.equal(baseBuild.args[baseBuild.args.indexOf('--target') + 1], 'base');
    assert.ok(baseBuild.args.includes(phpBase(selectedPhp, '54.0.0')));
    const build = calls.find(call => call.args.includes('compose') && call.args.includes('build') && call.args.includes('phpfpm'));
    const runnerBuild = calls.find(call => call.args.includes('compose') && call.args.includes('build') && call.args.includes('runner'));
    assert.ok(build && runnerBuild);
    assert.ok(calls.indexOf(baseBuild) < calls.indexOf(build), 'Build the local PHP base before its coverage image');
    assert.equal(build.args.includes('--pull'), false, 'The coverage image must reuse the local PHP base');
    assert.ok(runnerBuild.args.includes('--pull'), 'Refresh the published runner base separately');
    assert.equal(build.theme, theme);
    assert.equal(build.runner, runner);
    assert.equal(fs.readFileSync(path.join(directory, '.runtime/install-profile'), 'utf8'), `${theme} ${runner} ${platform} ${phpSeries} ${debug ? 'debug' : 'fast'}\n`);
    assert.equal(build.platform, platform);
    assert.equal(build.platformVersion, platform === 'mageos' ? configured('MAGEOS_VERSION') : '2.4.9');
    assert.equal(fs.existsSync(path.join(directory, '.runtime/compose.runner.yaml')), false, 'Retire the overlay that hid the Playwright viewer');
    assert.equal(build.magento, '2.4.9');
    assert.equal(build.core, browserVersions.CORE_VERSION);
    assert.equal(build.php, phpBase(selectedPhp, '54.0.0'));
    assert.equal(build.phpVersion, selectedPhp);
    assert.ok(calls.indexOf(sync) < calls.indexOf(build));
    const auth = calls.find(call => call.args.includes('upstream-composer-auth'));
    const volumeSetup = calls.find(call => call.args.includes('chown') && call.args.includes('/sock'));
    const phpStart = calls.find(call => call.args.includes('up') && call.args.at(-1) === 'phpfpm');
    assert.ok(volumeSetup && phpStart);
    assert.ok(volumeSetup.args.includes('run') && volumeSetup.args.includes('--no-deps'));
    assert.ok(calls.indexOf(volumeSetup) < calls.indexOf(phpStart), 'Socket ownership must be set before starting non-root PHP');
    assert.ok(phpStart.args.includes('--wait'), 'Wait for the PHP socket before Composer authentication');
    assert.ok(phpStart.args.includes('--force-recreate'), 'Reinstall setup must reset unhealthy containers and stale mounts');
    assert.ok(phpStart.args.includes('--no-deps'), 'Setup must start only PHP-FPM');
    const stoppedWeb = calls.find(call => call.args.includes('stop') && call.args.includes('app') && call.args.includes('phpfpm'));
    assert.ok(stoppedWeb && calls.indexOf(stoppedWeb) < calls.indexOf(volumeSetup), 'Stop web traffic and old FPM before volume initialization');
    assert.equal(Boolean(auth), platform === 'magento', 'Only Magento requires Marketplace authentication');
    const download = calls.find(call => call.args.includes('/application/docker/php/download-magento.sh'));
    const expose = calls.find(call => call.args.includes('run') && call.args.includes('workspace'));
    assert.ok(download && expose);
    if (auth) {
        assert.ok(calls.indexOf(phpStart) < calls.indexOf(auth));
        assert.ok(calls.indexOf(auth) < calls.indexOf(download));
    }
    assert.ok(calls.indexOf(download) < calls.indexOf(expose), 'Source must be downloaded before changing the installation');
    const domain = calls.find(call => call.args.includes('upstream-domain'));
    const certificate = calls.find(call => call.args.some(arg => arg.includes('openssl req')));
    if (containerOnly) {
        assert.equal(domain, undefined);
        assert.ok(!calls.some(call => call.command === 'sudo'));
        assert.ok(certificate?.args.includes('shop.magelens.test'));
        const webStart = calls.find(call => call.args.includes('up') && call.args.at(-1) === 'app');
        assert.ok(calls.indexOf(certificate) > calls.indexOf(expose));
        assert.ok(calls.indexOf(certificate) < calls.indexOf(webStart), 'HTTPS must exist before nginx starts');
    } else {
        assert.deepEqual(domain.args, ['upstream-domain', 'shop.magelens.test']);
        assert.ok(calls.indexOf(domain) > calls.indexOf(expose));
        assert.equal(certificate, undefined);
    }
    assert.match(fs.readFileSync(path.join(directory, '.env'), 'utf8'), /^APPLICATION_DOMAIN=shop\.magelens\.test$/m);
    assert.equal(calls.some(call => call.args.includes('exec') && call.args.includes('runner') && call.args.includes('cypress') && call.args.includes('verify')), runner === 'cypress');
    assert.ok(calls.some(call => call.args.includes('--print-viewer')), 'Every runner advertises the viewer');
    assert.ok(calls.some(call => call.args.includes('/opt/magelens/browser-smoke.cjs')));
    const deploy = calls.find(call => call.args.includes('deploy:mode:set'));
    if (debug) {
        assert.equal(deploy, undefined, 'Debug mode keeps the developer installation');
    } else {
        assert.deepEqual(deploy.args.slice(deploy.args.indexOf('deploy:mode:set')), ['deploy:mode:set', 'production']);
        const smoke = calls.find(call => call.args.includes('/opt/magelens/browser-smoke.cjs'));
        const provenance = calls.findLast(call => call.args.includes('/application/docker/php/xml-compiled-provenance.php'));
        assert.ok(calls.indexOf(smoke) < calls.indexOf(deploy), 'Deploy production after the developer smoke checks');
        assert.deepEqual(provenance.args.slice(-2), ['/application/docker/php/xml-compiled-provenance.php', 'a'.repeat(64)],
            'Record the compiled DI provenance after the deployment');
        assert.ok(calls.indexOf(deploy) < calls.indexOf(provenance));
    }
    assert.equal(fs.readFileSync(path.join(directory, '.runtime/installed'), 'utf8'), '11\n');
    assert.equal(fs.readFileSync(path.join(directory, '.runtime/coverage-profile'), 'utf8'),
        `1 ${demo ? 'demo' : 'application'} ${runner} managed\n${fs.realpathSync(directory)}\n`);
});
}
}
}
}

test('Core bootstrap rejects an unverified archive before extracting any runner files', t => {
    const directory = workspace(t);
    const pins = {CORE_REVISION: configured('CORE_REVISION'), CORE_VERSION: configured('CORE_VERSION'), CORE_SHA512: configured('CORE_SHA512')};
    assert.throws(() => stageCore(directory, pins, Buffer.from('stale')), /checksum mismatch/);
    assert.ok(!fs.existsSync(path.join(directory, '.runtime/core')));
});

test('host commands refuse corrupt archives and failed downloads before sourcing any code', t => {
    const cache = workspace(t);
    require('@magelens/core/coverage-command/v1/contract').seedLoader(cache);
    const archive = path.join(cache, 'magelens/core', configured('CORE_SHA512') + '.tar.gz');
    fs.mkdirSync(path.dirname(archive), {recursive: true});
    fs.writeFileSync(archive, 'corrupt');
    const run = () => spawnSync('bash', ['-eu', '-c', 'wget() { return 7; }; source bin/compose-project'],
        {cwd: root, encoding: 'utf8', env: {...process.env, XDG_CACHE_HOME: cache}});
    assert.match(run().stderr, /Core archive checksum mismatch/);
    assert.equal(fs.existsSync(archive), false);
    const offline = run();
    assert.notEqual(offline.status, 0);
    assert.match(offline.stderr, /Could not download Core/);
    assert.deepEqual(fs.readdirSync(path.dirname(archive)), []);
});
