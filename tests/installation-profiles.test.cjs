// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {projectFile} = require('./project-path.cjs');
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {syncDependencies} = require(projectFile('bin/sync-dependencies.cjs'));
const {runnerVersions} = require('@magelens/core/browser-runner/v1');
const versions = {
    ISTANBUL_LIB_REPORT_VERSION: '3.0.1', ISTANBUL_REPORTS_VERSION: '3.2.0',
    TEMPLATE_COVERAGE_VERSION: '1.1.2',
    ISTANBUL_LIB_COVERAGE_VERSION: '3.2.2', ISTANBUL_LIB_INSTRUMENT_VERSION: '6.0.3', NYC_VERSION: '18.0.0',
    HTML_VALIDATE_VERSION: '11.21.1', MUSTACHE_VERSION: '4.2.0', CORE_VERSION: '0.1.0-test.1', CORE_SHA512: 'ab'.repeat(64)};

test('switching runners prunes only runner dependencies and preserves Globby brought in by del', t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'magelens-profile-'));
    t.after(() => fs.rmSync(root, {recursive: true, force: true}));
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({name: 'profile-fixture', devDependencies: {unrelated: '1.0.0', del: '6.1.1', '@magelens/cypress-globby': 'npm:globby@11.1.0'}}));
    let resolutions = 0;
    const resolve = (_command, _args, {cwd}) => {
        resolutions++;
        const manifest = JSON.parse(fs.readFileSync(path.join(cwd, 'package.json')));
        fs.writeFileSync(path.join(cwd, 'package-lock.json'), JSON.stringify({lockfileVersion: 3, packages: {
            '': {devDependencies: manifest.devDependencies},
            'node_modules/globby': {version: '11.1.0'},
            ...Object.fromEntries(Object.entries(manifest.devDependencies).map(([name, version]) => [
                `node_modules/${name}`, name === '@magelens/core'
                    ? {peerDependencies: runnerVersions, version: versions.CORE_VERSION, resolved: version, integrity: 'sha512-' + Buffer.from(versions.CORE_SHA512, 'hex').toString('base64')}
                    : {version: runnerVersions[name] ?? version}
            ]))
        }}));
    };
    for (const runner of ['cypress', 'playwright', 'cypress']) {
        syncDependencies(root, {...versions, MAGELENS_RUNNER: runner}, resolve, {runnerPeers: runnerVersions});
        const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json')));
        const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json')));
        for (const name of ['cypress', '@cypress/code-coverage', '@playwright/test']) {
            const expected = runner === 'playwright' ? name === '@playwright/test' : name !== '@playwright/test';
            assert.equal(name in manifest.devDependencies, expected, `${runner}: ${name}`);
            assert.equal(`node_modules/${name}` in lock.packages, expected, `${runner} lock: ${name}`);
        }
        const selected = runner === 'cypress' ? 'cypress' : '@playwright/test';
        assert.equal(manifest.devDependencies[selected], '*');
        assert.equal(lock.packages['node_modules/' + selected].version, runnerVersions[selected]);
        assert.equal(manifest.devDependencies.unrelated, '1.0.0');
        assert.equal(manifest.devDependencies.del, '6.1.1');
        assert.equal(lock.packages['node_modules/del'].version, '6.1.1');
        assert.equal(lock.packages['node_modules/globby'].version, '11.1.0');
        assert.equal(manifest.devDependencies.globby, undefined, 'Globby is a transitive project dependency');
        if (runner === 'cypress') {
            assert.equal(manifest.devDependencies['@cypress/code-coverage'], '*');
            assert.equal(lock.packages['node_modules/@cypress/code-coverage'].version, runnerVersions['@cypress/code-coverage']);
            assert.ok(!('@magelens/cypress-globby' in manifest.devDependencies));
        }
        const core = 'https://codeload.github.com/MageLens/Core/tar.gz/refs/tags/v' + versions.CORE_VERSION;
        assert.equal(manifest.devDependencies['@magelens/core'], core);
        assert.equal(lock.packages['node_modules/@magelens/core'].resolved, core);
        assert.equal(syncDependencies(root, {...versions, MAGELENS_RUNNER: runner}, resolve), false);
    }
    assert.equal(resolutions, 3);
});

test('a stale environment cannot select a runner when the Core peer is missing or unpinned', t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'magelens-peers-'));
    t.after(() => fs.rmSync(root, {recursive: true, force: true}));
    for (const runner of ['cypress', 'playwright']) {
        const env = {...versions, MAGELENS_RUNNER: runner, CYPRESS_VERSION: '1.0.0', PLAYWRIGHT_VERSION: '1.0.0'};
        for (const runnerPeers of [{}, {cypress: '*', '@playwright/test': '^1.0.0'}]) {
            assert.throws(() => syncDependencies(root, env, assert.fail, {runnerPeers}), /Missing or invalid configured version/);
        }
    }
});

test('Cypress coverage requires an exact Core peer even with a stale environment pin', () => {
    const env = {...versions, CYPRESS_CODE_COVERAGE_VERSION: '1.0.0'};
    for (const version of [undefined, '*', '^1.0.0']) {
        const runnerPeers = {...runnerVersions, '@cypress/code-coverage': version};
        assert.throws(() => syncDependencies('/does-not-exist', env, assert.fail, {runnerPeers}),
            /Missing or invalid configured version for @cypress\/code-coverage/);
    }
});

test('unknown runners are rejected before modifying the installation', () => {
    assert.throws(() => syncDependencies('/does-not-exist', {...versions, MAGELENS_RUNNER: 'both'}), /runner/i);
});

function profileWorkspace(t, profile) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'magelens-platform-'));
    t.after(() => fs.rmSync(directory, {recursive: true, force: true}));
    for (const file of ['bin/common', 'bin/compose-project', 'bin/dependencies', 'bin/install', 'bin/run-coverage', 'bin/coverage-cleanup', 'bin/application-compose', 'bin/deploy-production', 'bin/production-deploy', 'install.sh', 'dependencies.yaml']) {
        fs.mkdirSync(path.dirname(path.join(directory, file)), {recursive: true});
        fs.copyFileSync(projectFile(file), path.join(directory, file));
    }
    fs.mkdirSync(path.join(directory, '.runtime'));
    fs.writeFileSync(path.join(directory, '.runtime/install-profile'), profile + '\n');
    return directory;
}

function rejectWithoutChanges(t, profile, command, error, environment = {}) {
    const directory = profileWorkspace(t, profile);
    const preserved = {
        '.runtime/install-profile': profile + '\n',
        '.runtime/installed': '3\n',
        '.runtime/compose-project-name': 'existing-shop\n',
        '.env': 'COMPOSE_PROJECT_NAME=existing-shop\nAPPLICATION_DOMAIN=existing.test\n',
        'src/.application-source-ready': '',
        'src/app/etc/env.php': '<?php return [];\n',
        'src/composer.json': '{"require":{}}\n'
    };
    for (const [file, contents] of Object.entries(preserved)) {
        fs.mkdirSync(path.dirname(path.join(directory, file)), {recursive: true});
        fs.writeFileSync(path.join(directory, file), contents);
    }
    fs.mkdirSync(path.join(directory, 'commands'));
    fs.writeFileSync(path.join(directory, 'commands/docker'), '#!/bin/sh\ntouch docker-invoked\nexit 99\n', {mode: 0o755});
    const result = spawnSync('bash', command, {cwd: directory, encoding: 'utf8',
        env: {...process.env, ...environment, PATH: `${directory}/commands:${process.env.PATH}`}});
    assert.equal(result.status, 1, result.stderr);
    if (error) {
        assert.match(result.stderr, error);
    } else {
        assert.match(result.stderr, /Legacy non-CSP Hyva.*no longer supported/);
        assert.match(result.stderr, /separate checkout using --hyva, the same platform flag/);
        assert.match(result.stderr, /Keep the existing profile, Docker project and data unchanged/);
    }
    for (const [file, contents] of Object.entries(preserved)) {
        assert.equal(fs.readFileSync(path.join(directory, file), 'utf8'), contents, file);
    }
    assert.equal(fs.existsSync(path.join(directory, 'docker-invoked')), false);
    assert.equal(fs.existsSync(path.join(directory, '.runtime/workflow.lock')), false);
}

test('demo installation rejects invalid record storage before changing the installation', t => {
    rejectWithoutChanges(t, 'luma cypress magento 8.5 debug', ['install.sh', '--demo'],
        /MAGELENS_RECORDS must be raw or compressed/, {MAGELENS_RECORDS: 'zip'});
});

for (const flag of ['--nocsp', '-nocsp']) {
    for (const args of [[flag], ['--hyva', flag], [flag, '--hyva', '--playwright']]) {
        test(`removed flags ${args.join(' ')} fail without changing an existing installation`, t => {
            rejectWithoutChanges(t, 'luma cypress magento', ['install.sh', ...args]);
        });
    }
}

for (const platform of ['', ' magento', ' mageos']) {
    for (const runner of ['cypress', 'playwright']) {
        test(`legacy ${runner}${platform} profile rejects installer and runtime commands without changes`, t => {
            for (const command of [
                ['install.sh'], ['install.sh', '--hyva', '--mageos'],
                ['bin/run-coverage'], ['bin/application-compose', 'up', '-d']
            ]) rejectWithoutChanges(t, `hyva-legacy ${runner}${platform}`, command);
        });
    }
}

for (const [profile, platform, versionKey, phpSeries = '8.4'] of [
    ['hyva playwright', 'magento', 'MAGENTO_VERSION'],
    ['luma cypress magento', 'magento', 'MAGENTO_VERSION'],
    ['hyva playwright mageos', 'mageos', 'MAGEOS_VERSION'],
    ['hyva playwright mageos 8.5', 'mageos', 'MAGEOS_VERSION', '8.5']
]) {
    test(`saved profile ${profile} selects the platform and PHP for subsequent commands`, t => {
        const directory = profileWorkspace(t, profile);
        const result = spawnSync('bash', ['-c', 'source "$1/bin/common"; printf "%s %s %s\\n" "$MAGELENS_THEME" "$MAGELENS_RUNNER" "$MAGELENS_PLATFORM:$MAGELENS_PLATFORM_VERSION:$MAGELENS_PHP_SERIES"', 'test', directory],
            {encoding: 'utf8', env: {...process.env, MAGELENS_PLATFORM: 'invalid', MAGELENS_PLATFORM_VERSION: 'stale'}});
        assert.equal(result.status, 0, result.stderr);
        const version = fs.readFileSync(path.join(directory, 'dependencies.yaml'), 'utf8').match(new RegExp(`^${versionKey}: "([^"]+)"`, 'm'))[1];
        assert.equal(result.stdout.trim(), `${profile.split(' ').slice(0, 2).join(' ')} ${platform}:${version}:${phpSeries}`);
    });
}

for (const [profile, mode] of [['luma cypress mageos 8.4', 'debug'], ['luma cypress mageos 8.4 debug', 'debug'], ['luma cypress mageos 8.4 fast', 'fast']]) {
    test(`profile ${profile} selects ${mode} mode; profiles before the mode selection were installed for development`, t => {
        const directory = profileWorkspace(t, profile);
        const result = spawnSync('bash', ['-c', 'source "$1/bin/common"; printf "%s\\n" "$MAGELENS_MODE"', 'test', directory],
            {encoding: 'utf8', env: {...process.env, MAGELENS_MODE: 'stale'}});
        assert.equal(result.status, 0, result.stderr);
        assert.equal(result.stdout.trim(), mode);
    });
}

for (const profile of ['luma cypress unknown', 'luma cypress mageos 8.6', 'luma cypress mageos 8.4 production', 'luma cypress mageos 8.4 fast extra']) {
    test(`invalid profile ${profile} fails before invoking Docker`, t => {
        const directory = profileWorkspace(t, profile);
        const result = spawnSync('bash', [path.join(directory, 'bin/common')], {encoding: 'utf8'});
        assert.equal(result.status, 1);
        assert.match(result.stderr, /Invalid .runtime\/install-profile/);
    });
}

for (const [description, containerVersion, imageVersion, sourceVersion, savedSeries, expected] of [
    ['installed PHP 8.5 container takes precedence', '8.5.13', '8.4.28', '8.4.28', '', '8.5'],
    ['saved PHP image identifies a removed container', '', '8.5.13', '8.4.28', '', '8.5'],
    ['source recipe identifies PHP with Docker offline and a runner image selected', null, '', '8.5.13', '', '8.5'],
    ['existing PHP 8.4 survives the new default', '8.4.28', '', '8.5.13', '', '8.4'],
    ['four-field profile takes precedence over installation artifacts', '8.5.13', '', '8.5.13', '8.4', '8.4']
]) {
    test(description, t => {
        const profile = ['luma', 'cypress', 'magento', savedSeries].filter(Boolean).join(' ');
        const directory = profileWorkspace(t, profile);
        const digest = 'ghcr.io/magelens/php@sha256:' + 'a'.repeat(64);
        fs.writeFileSync(path.join(directory, '.env'), 'COMPOSE_PROJECT_NAME=existing-shop\n');
        fs.writeFileSync(path.join(directory, '.runtime/compose-project-name'), 'existing-shop\n');
        fs.writeFileSync(path.join(directory, '.runtime/compose.images.yaml'), imageVersion
            ? `services:\n  phpfpm:\n    build:\n      args:\n        PHP_IMAGE: ${digest}\n`
            : 'services:\n  runner:\n    image: ghcr.io/magelens/cypress@sha256:example\n');
        fs.writeFileSync(path.join(directory, '.runtime/php-base.Dockerfile'),
            `FROM php:${sourceVersion}-fpm-bookworm@sha256:${'b'.repeat(64)} AS base\n`);
        fs.mkdirSync(path.join(directory, 'commands'));
        fs.writeFileSync(path.join(directory, 'commands/docker'), `#!/bin/bash
printf '%s\\n' "$*" >> docker-calls
case "$1 $2" in
    'ps -a') [ "$CONTAINER_VERSION" != offline ] || exit 1
        [[ " $* " == *" label=com.docker.compose.project=existing-shop "* ]] &&
        [[ " $* " == *" label=com.docker.compose.project.working_dir=$(pwd -P) "* ]] &&
        [[ " $* " == *" label=com.docker.compose.service=phpfpm "* ]] &&
        [[ " $* " == *" label=com.docker.compose.oneoff=False "* ]] || exit 1
        echo 0123456789ab ;;
    'container inspect') [ "$5" = 0123456789ab ] || exit 1
        if [ -n "$CONTAINER_VERSION" ]; then echo "PHP_VERSION=$CONTAINER_VERSION"; fi ;;
    'image inspect') [ "$5" = "$IMAGE_REF" ] && [ -n "$IMAGE_VERSION" ] || exit 1
        echo "PHP_VERSION=$IMAGE_VERSION" ;;
    *) exit 99 ;;
esac
`, {mode: 0o755});
        const result = spawnSync('bash', ['-c', 'source bin/common; printf "%s\\n" "$MAGELENS_PHP_SERIES"'], {
            cwd: directory, encoding: 'utf8',
            env: {...process.env, PATH: `${directory}/commands:${process.env.PATH}`, COMPOSE_PROJECT_NAME: 'other-shop',
                CONTAINER_VERSION: containerVersion ?? 'offline', IMAGE_REF: digest, IMAGE_VERSION: imageVersion}
        });
        assert.equal(result.status, 0, result.stderr);
        assert.equal(result.stdout.trim(), expected);
        assert.equal(fs.readFileSync(path.join(directory, '.runtime/install-profile'), 'utf8'), profile + '\n');
        assert.equal(fs.existsSync(path.join(directory, 'docker-calls')), !savedSeries);
    });
}

for (const platform of ['magento', 'mageos']) {
    test(`reinstall cannot switch an existing ${platform} application to the other platform`, t => {
        const directory = profileWorkspace(t, `luma cypress ${platform}`);
        fs.mkdirSync(path.join(directory, 'src'));
        fs.writeFileSync(path.join(directory, 'src/.application-source-ready'), '');
        fs.writeFileSync(path.join(directory, '.runtime/installed'), '3\n');
        fs.mkdirSync(path.join(directory, 'commands'));
        fs.writeFileSync(path.join(directory, 'commands/docker'), '#!/bin/sh\nif [ "$*" = "compose version --short" ]; then echo 2.24.4; fi\n', {mode: 0o755});
        const result = spawnSync('bash', ['bin/install', platform === 'magento' ? '--mageos' : '--magento'],
            {cwd: directory, encoding: 'utf8', env: {...process.env, PATH: `${directory}/commands:${process.env.PATH}`}});
        assert.equal(result.status, 1);
        assert.match(result.stderr, /changing platforms in place is not supported/);
        assert.equal(fs.readFileSync(path.join(directory, '.runtime/install-profile'), 'utf8'), `luma cypress ${platform}\n`);
        assert.equal(fs.readFileSync(path.join(directory, '.runtime/installed'), 'utf8'), '3\n');
        assert.equal(fs.existsSync(path.join(directory, '.runtime/workflow.lock')), false);
    });
}

test('both installer entry points reject unsupported and missing PHP values before changes', t => {
    for (const entry of ['install.sh', 'bin/install']) {
        for (const args of [['--php', '8.6'], ['--php=8.6'], ['--php'], ['--php', '--mageos']]) {
            rejectWithoutChanges(t, 'luma cypress magento', [entry, ...args], /choose 8\.4 or 8\.5|requires 8\.4 or 8\.5/i);
        }
    }
});

for (const [profile, saved] of [['luma cypress mageos 8.4 debug', 'luma cypress mageos 8.4 fast'], ['luma cypress mageos 8.4', 'luma cypress mageos 8.4 fast'],
    ['luma cypress mageos 8.4 fast', 'luma cypress mageos 8.4 fast']]) {
    for (const deployed of [true, false]) {
        test(`deploy-production ${deployed ? 'switches' : 'keeps'} profile ${profile} ${deployed ? 'to Fast mode' : 'when the deployment fails'}`, t => {
            const directory = profileWorkspace(t, profile);
            fs.writeFileSync(path.join(directory, '.runtime/installed'), '6\n');
            fs.writeFileSync(path.join(directory, '.env'), 'COMPOSE_PROJECT_NAME=existing-shop\n');
            fs.writeFileSync(path.join(directory, '.runtime/compose-project-name'), 'existing-shop\n');
            fs.mkdirSync(path.join(directory, 'commands'));
            fs.writeFileSync(path.join(directory, 'commands/docker'), `#!/bin/bash
case "$*" in
    'compose version --short') echo 2.24.4 ;;
    *deploy:mode:set*) [ "$DEPLOYED" = 1 ] ;;
    *xml-compiled-provenance.php) printf '%064d\\n' 0 ;;
esac
`, {mode: 0o755});
            const result = spawnSync('bash', ['bin/deploy-production'], {cwd: directory, encoding: 'utf8',
                env: {...process.env, PATH: `${directory}/commands:${process.env.PATH}`, COMPOSE_PROJECT_NAME: '', DEPLOYED: deployed ? '1' : '0'}});
            assert.equal(result.status, deployed ? 0 : 1, result.stderr);
            assert.equal(fs.readFileSync(path.join(directory, '.runtime/install-profile'), 'utf8'), (deployed ? saved : profile) + '\n');
            assert.equal(fs.existsSync(path.join(directory, '.runtime/workflow.lock')), false);
        });
    }
}

test('runner recovery verifies the saved target before setup and retains the profile on setup failure', t => {
    const directory = profileWorkspace(t, 'luma cypress mageos 8.5 debug');
    const write = (file, value) => fs.writeFileSync(path.join(directory, file), value);
    write('.runtime/installed', '11\n');
    fs.mkdirSync(path.join(directory, 'commands'));
    write('commands/docker', '#!/bin/sh\ntouch invoked\nexit 1\n');
    fs.chmodSync(path.join(directory, 'commands/docker'), 0o755);
    const run = (...args) => spawnSync('bash', args, {cwd: directory, encoding: 'utf8',
        env: {...process.env, PATH: directory + '/commands:' + process.env.PATH}});
    const file = '.runtime/coverage-profile';
    for (const runner of ['playwright', 'broken']) {
        const profile = `1 application ${runner} managed\n${fs.realpathSync(directory)}\n`;
        write(file, profile);
        assert.equal(run('bin/run-coverage', '--start').status, 1);
        assert.equal(run('install.sh').status, 1);
        assert.ok(!fs.existsSync(path.join(directory, 'invoked')));
        const retry = run('install.sh', '--runner=cypress');
        assert.equal(retry.status, 1);
        assert.match(retry.stderr, /Docker is unavailable/);
        assert.equal(fs.readFileSync(path.join(directory, file), 'utf8'), profile);
        fs.unlinkSync(path.join(directory, 'invoked'));
    }
    write(file, `1 application cypress managed\n${fs.realpathSync(directory)}\n`);
    fs.unlinkSync(path.join(directory, '.runtime/install-profile'));
    assert.match(run('install.sh', '--runner=playwright').stderr, /Cannot determine the platform/);
    assert.ok(!fs.existsSync(path.join(directory, 'invoked')));
    fs.mkdirSync(path.join(directory, 'src'), {recursive: true});
    write('src/composer.json', '{"name":"mage-os/project-community-edition"}');
    const recover = run('install.sh', '--runner=playwright', '--mageos', '--debug');
    assert.match(recover.stderr, /Docker is unavailable/);
    fs.unlinkSync(path.join(directory, 'invoked'));
    assert.equal(fs.readFileSync(path.join(directory, 'src/composer.json'), 'utf8'), '{"name":"mage-os/project-community-edition"}');
    write('.runtime/install-profile', 'luma\n');
    const incomplete = run('install.sh', '--runner=cypress');
    assert.equal(incomplete.status, 1);
    assert.match(incomplete.stderr, /Missing saved runner/);
    assert.ok(!fs.existsSync(path.join(directory, 'invoked')));
    write('.runtime/install-profile', 'luma cypress mageos 8.5 debug\n');
    write(file, '1 application cypress managed\n/\n');
    assert.equal(run('install.sh', '--playwright').status, 1);
    assert.ok(!fs.existsSync(path.join(directory, 'invoked')));
});
