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
            ['--from-markshust', 'shop', '--project-name', 'shop']]) {
            const result = spawnSync('bash', [path.join(workspace, entry), ...args], {cwd: dir, encoding: 'utf8'});
            assert.equal(result.status, 1);
            assert.match(result.stderr, /requires|Migration detects/);
            assert.equal(fs.existsSync(path.join(workspace, '.runtime')), false);
        }
    });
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
        mkdir -p "$migration" shop/vendor
        touch shop/composer.json shop/composer.lock shop/vendor/autoload.php
        source_php() { tar -cf - -C shop .; return "$RESULT"; }
        copy_store`;
    assert.equal(run(setup, {RESULT: '1'}).status, 1);
    assert.equal(fs.existsSync(path.join(dir, 'src')), false);
    const success = run(setup, {RESULT: '0'});
    assert.equal(success.status, 0, success.stderr);
    fs.writeFileSync(path.join(dir, 'src/composer.json'), 'local edit');
    assert.equal(run(setup, {RESULT: '1'}).status, 0);
    assert.equal(fs.readFileSync(path.join(dir, 'src/composer.json'), 'utf8'), 'local edit');
});

for (const failure of ['export', 'import']) {
    test(`interrupted ${failure} has no completion marker, retries use a fresh schema and never replay a completed import`, t => {
        const {dir, run} = fixture(t);
        const script = `
            mkdir -p "$migration"
            source_database() { echo private-data; [[ "$FAIL" != export ]]; }
            source_php() { echo private-config; }
            dc() {
                if [[ $1 == run ]]; then cat >/dev/null; echo configured; return; fi
                if [[ "$*" == *MYSQL_ROOT_PASSWORD* ]]; then cat >>queries; return; fi
                cat >/dev/null
                [[ "$FAIL" != import ]]
            }
            import_store`;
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
        MAGELENS_PLATFORM=magento MAGELENS_THEME=luma
        preflight() { exit 99; }
        plan_migration
        exit 98`);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Already migrated/);
    assert.equal(fs.readFileSync(path.join(dir, 'copy/src/edit'), 'utf8'), 'local\n');
});
