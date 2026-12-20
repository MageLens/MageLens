// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const root = path.resolve(__dirname, '../compose');

function fixture(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'migration-'));
    t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
    fs.mkdirSync(path.join(dir, 'shop'));
    fs.writeFileSync(path.join(dir, 'shop/compose.yaml'), '');
    const run = (script, env = {}) => spawnSync('bash', ['-c', `
        set -euo pipefail
        source "$1/bin/install-markshust"
        ROOT=$PWD
        say() { echo "$*"; }
        fail() { echo "$*" >&2; exit 1; }
        ${script}`, 'test', root], {cwd: dir, encoding: 'utf8', env: {...process.env, ...env}});
    return {dir, run};
}

for (const entry of ['install.sh', 'bin/install']) {
    test(`${entry} rejects unsafe combinations before inspecting Docker or creating a workspace`, t => {
        const {dir} = fixture(t);
        const workspace = path.join(dir, 'copy');
        for (const file of ['install.sh', 'dependencies.yaml', 'bin/install', 'bin/common', 'bin/dependencies',
            'bin/environment', 'bin/install-markshust']) {
            fs.mkdirSync(path.dirname(path.join(workspace, file)), {recursive: true});
            fs.copyFileSync(path.join(root, file), path.join(workspace, file));
        }
        for (const args of [['--dry-run'], ['--from-markshust'], ['--from-markshust', 'shop', '--demo'],
            ['--from-markshust', 'shop', '--project-name', 'shop'],
            ['--from-markshust', 'shop', '--magento', '--mageos']]) {
            const result = spawnSync('bash', [path.join(workspace, entry), ...args], {cwd: dir, encoding: 'utf8'});
            assert.equal(result.status, 1);
            assert.match(result.stderr, /requires|Migration detects|Choose either/);
            assert.equal(fs.existsSync(path.join(workspace, '.runtime')), false);
        }
    });
}

function completedMigration(t, platform) {
    const {dir} = fixture(t);
    const workspace = path.join(dir, 'copy');
    for (const file of ['install.sh', 'dependencies.yaml', 'bin/install', 'bin/common', 'bin/dependencies',
        'bin/environment', 'bin/install-markshust']) {
        fs.mkdirSync(path.dirname(path.join(workspace, file)), {recursive: true});
        fs.copyFileSync(path.join(root, file), path.join(workspace, file));
    }
    const saved = {'install-profile': `luma cypress ${platform} 8.5 fast\n`, installed: '7\n',
        'markshust/plan': fs.realpathSync(path.join(dir, 'shop')) + '\n'};
    for (const [file, contents] of Object.entries(saved)) {
        fs.mkdirSync(path.dirname(path.join(workspace, '.runtime', file)), {recursive: true});
        fs.writeFileSync(path.join(workspace, '.runtime', file), contents);
    }
    const migrate = (...args) => spawnSync('bash', [path.join(workspace, 'install.sh'), '--from-markshust', 'shop', ...args], {cwd: dir, encoding: 'utf8'});
    return {workspace, saved, migrate};
}

test('repeating a completed Mage-OS migration changes nothing and refuses the other platform', t => {
    const {workspace, saved, migrate} = completedMigration(t, 'mageos');
    for (const args of [[], ['--mageos']]) {
        const result = migrate(...args);
        assert.equal(result.status, 0, result.stderr);
        assert.match(result.stdout, /Already migrated/);
    }
    const refused = migrate('--magento');
    assert.equal(refused.status, 1);
    assert.match(refused.stderr, /--magento does not match this store, which uses mageos/);
    for (const [file, contents] of Object.entries(saved)) {
        assert.equal(fs.readFileSync(path.join(workspace, '.runtime', file), 'utf8'), contents);
    }
});

for (const [platform, vendor] of [['magento', 'magento'], ['mageos', 'mage-os']]) {
    for (const dryRun of [false, true]) {
        test(`repeated ${platform} ${dryRun ? 'preview' : 'migration'} requests the missing profile before confirming a platform`, t => {
            const {workspace, saved, migrate} = completedMigration(t, platform);
            const profile = path.join(workspace, '.runtime/install-profile');
            const composer = path.join(workspace, 'src/composer.json');
            const project = JSON.stringify({name: `${vendor}/project-community-edition`});
            fs.mkdirSync(path.dirname(composer));
            fs.writeFileSync(composer, project);
            fs.unlinkSync(profile);
            const args = dryRun ? ['--dry-run'] : [];
            for (const flag of ['--magento', '--mageos']) {
                const result = migrate(...args, flag);
                assert.equal(result.status, 1);
                assert.match(result.stderr, /Restore \.runtime\/install-profile/);
                assert.doesNotMatch(result.stderr, /does not match|pass --\./);
            }
            const unchanged = migrate(...args);
            assert.equal(unchanged.status, 0, unchanged.stderr);
            assert.match(unchanged.stdout, /Already migrated/);
            assert.equal(fs.existsSync(profile), false);
            assert.equal(fs.readFileSync(composer, 'utf8'), project);
            for (const file of ['installed', 'markshust/plan']) {
                assert.equal(fs.readFileSync(path.join(workspace, '.runtime', file), 'utf8'), saved[file]);
            }
        });
    }
}

for (const [detected, name] of [['magento', 'Magento Open Source'], ['mageos', 'Mage-OS']]) {
    for (const requested of ['', 'magento', 'mageos']) {
        for (const dryRun of [0, 1]) {
            test(`${dryRun ? 'preview' : 'migration'} of a ${detected} store with ${requested ? `--${requested}` : 'no platform flag'}`, t => {
                const {dir, run} = fixture(t);
                fs.mkdirSync(path.join(dir, 'copy/docker/php'), {recursive: true});
                fs.writeFileSync(path.join(dir, 'copy/docker/php/markshust-source.php'), '');
                const result = run(`
                    cd copy
                    ROOT=$PWD
                    markshust=../shop dry_run=$DRY_RUN requested_project='' requested_domain='' demo=0 php_requested=0
                    requested_platform=$REQUESTED MAGELENS_THEME=luma MAGELENS_RUNNER=cypress MAGELENS_MODE=fast container_only=1
                    preflight() { :; }
                    select_php() { :; }
                    docker() {
                        case "$*" in
                            'context inspect'*) echo unix:///docker.sock ;;
                            'volume inspect'*) echo local:0 ;;
                            *config_files*) echo "$shop/compose.yaml" ;;
                            *'ps -q '*) echo "\${*: -1}" ;;
                            *Config.Image*phpfpm) echo markoshust/magento-php:8.4 ;;
                            *Config.Image*app) echo markoshust/magento-nginx:1 ;;
                            *Config.Image*db) echo mariadb:11.4 ;;
                            *'/var/lib/mysql'*) echo database ;;
                        esac
                    }
                    source_container() { echo "$1"; }
                    source_database() {
                        case $1 in
                            name) echo shop ;;
                            objects) echo '0 0' ;;
                            size) echo '1 1 0' ;;
                        esac
                    }
                    source_php() { [[ $1 != php ]] || echo "$DETECTED 1.0.0 8.4 $(printf '%064d' 0) $NAME"; }
                    check_migration_space() { :; }
                    migration_ports() { echo "$1"; }
                    lock_workflow() { echo copying; exit 0; }
                    plan_migration`, {DETECTED: detected, NAME: name, REQUESTED: requested, DRY_RUN: String(dryRun)});
                if (requested && requested !== detected) {
                    assert.equal(result.status, 1);
                    assert.match(result.stderr, new RegExp(`--${requested} does not match this store, which uses ${detected}`));
                    assert.doesNotMatch(result.stdout, /Found|Destination|copying/);
                } else {
                    assert.equal(result.status, 0, result.stderr);
                    assert.match(result.stdout, new RegExp(`Found .* \\(${name} 1\\.0\\.0, PHP 8\\.4, 1 tables\\)`));
                    assert.equal(/copying/.test(result.stdout), !dryRun);
                }
                assert.deepEqual(fs.readdirSync(path.join(dir, 'copy')), ['docker']);
            });
        }
    }
}

test('migration avoids a published port and rejects ambiguous running services', t => {
    const {run} = fixture(t);
    const ports = run('docker() { echo "127.0.0.1:18080->80/tcp"; }; migration_ports 18080');
    assert.equal(ports.status, 0, ports.stderr);
    assert.ok(Number(ports.stdout) > 18080);
    const result = run('shop=shop; docker() { printf "%064d\\n" 1 2; }; source_container db');
    assert.equal(result.status, 1);
    assert.match(result.stderr, /one running db/);
});

test('interrupted copy never publishes src and a retry preserves subsequent edits', t => {
    const {dir, run} = fixture(t);
    const setup = `
        mkdir -p "$migration" shop/vendor shop/app/etc
        printf '<?php /* keep formatting */ return [];\\n' > shop/app/etc/env.php
        touch shop/composer.json shop/composer.lock shop/vendor/autoload.php
        source_php() { tar -cf - -C shop .; return "$RESULT"; }
        copy_store`;
    for (let attempt = 0; attempt < 2; attempt++) {
        assert.equal(run(setup, {RESULT: '1'}).status, 1);
        assert.equal(fs.existsSync(path.join(dir, 'src')), false);
        assert.deepEqual(fs.readdirSync(path.join(dir, '.runtime/markshust')), []);
    }
    const success = run(setup, {RESULT: '0'});
    assert.equal(success.status, 0, success.stderr);
    const env = path.join(dir, 'src/app/etc/env.php');
    assert.deepEqual(fs.readFileSync(env), fs.readFileSync(path.join(dir, 'shop/app/etc/env.php')));
    assert.equal(fs.statSync(env).mode & 0o777, 0o600);
    const runtime = path.join(dir, '.runtime/markshust/env.php');
    fs.writeFileSync(runtime, 'local settings');
    fs.writeFileSync(path.join(dir, 'src/composer.json'), 'local edit');
    assert.equal(run(setup, {RESULT: '1'}).status, 0);
    assert.equal(fs.readFileSync(path.join(dir, 'src/composer.json'), 'utf8'), 'local edit');
    assert.equal(fs.readFileSync(runtime, 'utf8'), 'local settings');
    assert.deepEqual(fs.readFileSync(env), fs.readFileSync(path.join(dir, 'shop/app/etc/env.php')));
});

test('stored routines, scheduled events and unavailable metadata block migration before a new schema is created', t => {
    const {run} = fixture(t);
    const script = `
        source_database() { [[ $1 == objects && -n "$COUNTS" ]] || return 1; echo "$COUNTS"; }
        dc() { echo created; }
        import_store`;
    for (const counts of ['1 0', '0 1', '']) {
        const result = run(script, {COUNTS: counts});
        assert.equal(result.status, 1);
        assert.match(result.stderr, /stored routines/);
        assert.doesNotMatch(result.stdout, /created|Streaming/);
    }
});

for (const failure of ['export', 'import']) {
    test(`interrupted ${failure} has no completion marker, retries use a fresh schema and never replay a completed import`, t => {
        const {dir, run} = fixture(t);
        const script = `
            mkdir -p "$migration"
            source_database() {
                if [[ $1 == objects ]]; then echo '0 0'; return; fi
                echo private-data
                [[ "$FAIL" != export ]]
            }
            source_php() { exit 99; }
            dc() {
                if [[ $1 == run ]]; then cat >/dev/null; echo configured; return; fi
                if [[ "$*" == *MYSQL_ROOT_PASSWORD* ]]; then cat >>queries; return; fi
                cat >/dev/null
                [[ "$FAIL" != import ]]
            }
            import_store
            configure_migrated_store`;
        const failed = run(script, {FAIL: failure});
        assert.equal(failed.status, 1);
        assert.doesNotMatch(failed.stdout + failed.stderr, /private-|configured/);
        const marker = path.join(dir, '.runtime/markshust/database');
        assert.equal(fs.existsSync(marker), false);
        const success = run(script, {FAIL: ''});
        assert.equal(success.status, 0, success.stderr);
        assert.match(success.stdout, /configured/);
        const saved = fs.readFileSync(marker, 'utf8').trim();
        assert.match(saved, /^ml[a-f0-9]{16}$/);
        assert.equal(run(script, {FAIL: failure}).status, 0);
        const queries = fs.readFileSync(path.join(dir, 'queries'), 'utf8').trim().split('\n');
        assert.equal(queries.length, 2);
        assert.notEqual(queries[0], queries[1]);
        assert.ok(queries[1].includes(saved));
        assert.doesNotMatch(queries.join(''), /DROP|DELETE|TRUNCATE/);
    });
}

test('a completed migration is a no-op even when the source services are stopped', t => {
    const {dir, run} = fixture(t);
    const result = run(`
        mkdir -p copy/.runtime/markshust copy/src
        cd copy
        ROOT=$PWD
        echo "$(cd ../shop && pwd -P)" > .runtime/markshust/plan
        echo 7 > .runtime/installed
        echo local > src/edit
        markshust=../shop dry_run=0 requested_project='' requested_domain='' demo=0 php_requested=0
        requested_platform= installed_platform=magento MAGELENS_THEME=luma
        preflight() { exit 99; }
        plan_migration
        exit 98`);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Already migrated/);
    assert.equal(fs.readFileSync(path.join(dir, 'copy/src/edit'), 'utf8'), 'local\n');
});

test('recovery removes abandoned staging directories without following links or deleting other state', t => {
    const {dir, run} = fixture(t);
    const result = run(`
        mkdir -p "$migration/copy.a1234567/pub/media" "$migration/copy.notes"
        touch "$migration/plan" "$migration/copy.a1234567/pub/media/image"
        ln -s "$PWD/shop" "$migration/copy.b1234567"
        clean_abandoned_copies`);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(fs.readdirSync(path.join(dir, '.runtime/markshust')).sort(), ['copy.b1234567', 'copy.notes', 'plan']);
    assert.ok(fs.existsSync(path.join(dir, 'shop/compose.yaml')));
});

test('migration space checks budget only for unfinished stages', t => {
    const {dir, run} = fixture(t);
    const check = available => run(`
        database_size=500 destination=$PWD
        df() { echo "disk 0 0 $FREE"; }
        source_php() { echo measured >>measurements; echo "10000 ."; }
        check_migration_space`, {FREE: String(1048576 + available)});
    assert.equal(check(10999).status, 1);
    assert.equal(check(11000).status, 0);
    fs.mkdirSync(path.join(dir, 'src'));
    fs.writeFileSync(path.join(dir, 'src/.magelens-markshust'), '');
    assert.equal(check(999).status, 1);
    assert.equal(check(1000).status, 0);
    fs.mkdirSync(path.join(dir, '.runtime/markshust'), {recursive: true});
    fs.writeFileSync(path.join(dir, '.runtime/markshust/database'), 'ml0123456789abcdef\n');
    assert.equal(check(0).status, 0);
    assert.equal(fs.readFileSync(path.join(dir, 'measurements'), 'utf8'), 'measured\nmeasured\n');
});

test('first migration pipes the resolved key privately and maintenance never requests it again', t => {
    const {dir, run} = fixture(t);
    const script = `
        mkdir -p "$migration" docker/php
        touch docker/php/markshust-source.php
        echo ml0123456789abcdef > "$migration/database"
        markshust=shop
        source_php() {
            [[ "$*" == *--transfer-key ]] || exit 98
            echo requested >>requests
            printf '"private-test-value"'
        }
        dc() {
            echo "$@"
            if [[ "$*" == *--receive-key ]]; then
                [[ $(cat) == '"private-test-value"' ]] || exit 99
                echo initialized > "$migration/env.php"
            else
                [[ -z $(cat) ]] || exit 97
            fi
        }
        configure_migrated_store
        configure_migrated_store
        markshust=''
        configure_migrated_store`;
    const result = run(script);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(fs.readFileSync(path.join(dir, 'requests'), 'utf8'), 'requested\n');
    assert.equal(result.stdout.match(/--receive-key/g)?.length, 1);
    assert.doesNotMatch(result.stdout + result.stderr, /private-test-value/);
});
