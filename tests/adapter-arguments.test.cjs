// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');

for (const adapter of ['warden', 'ddev']) test(`${adapter} help works before loading Core or the store environment`, t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'store help '));
    t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
    for (const command of ['wget', 'curl', 'docker', 'node', adapter]) {
        fs.writeFileSync(path.join(dir, command), '#!/bin/sh\ntouch "$XDG_CACHE_HOME/invoked"\nexit 91\n', {mode: 0o755});
    }
    const env = {...process.env, PATH: dir + path.delimiter + process.env.PATH, XDG_CACHE_HOME: dir};
    const command = path.resolve(__dirname, '../compose/bin', adapter + '-coverage');
    for (const args of [['--help'], ['-h'], ['--help', '--invalid']]) {
        const result = spawnSync(command, args, {cwd: dir, env, encoding: 'utf8'});
        assert.equal(result.status, 0, result.stderr);
        assert.ok(result.stdout.includes('Usage: bin/' + adapter + '-coverage'));
        assert.equal(fs.existsSync(path.join(dir, 'invoked')), false);
        assert.equal(fs.existsSync(path.join(dir, 'magelens')), false);
    }
});
