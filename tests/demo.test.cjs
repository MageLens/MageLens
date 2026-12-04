// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const assert = require('node:assert/strict');
const {execFileSync, spawnSync} = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {test} = require('node:test');
const {projectFile} = require('./project-path.cjs');

const commit = 'a'.repeat(40);
const cases = ['luma-cypress', 'luma-playwright', 'hyva-cypress', 'hyva-playwright'];

function workspace(t) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'magelens-demo-check-'));
    t.after(() => fs.rmSync(directory, {recursive: true, force: true}));
    return directory;
}

function report(directory, name, attempt) {
    const [theme, runner] = name.split('-');
    const source = path.join(directory, `demo-report-${name}-attempt-${attempt}`);
    fs.mkdirSync(source, {recursive: true});
    fs.writeFileSync(path.join(source, 'index.html'), '<h1>Coverage</h1>');
    fs.writeFileSync(path.join(source, 'demo-result.json'), JSON.stringify({commit, theme, runner, run: name}));
    fs.writeFileSync(path.join(source, 'summary.json'), JSON.stringify({run: name}));
}

function assemble(directory, matrix) {
    return spawnSync(process.execPath, [
        path.join(__dirname, 'demo/assemble-site.cjs'), directory, path.join(directory, 'site'), commit, '2', matrix
    ], {encoding: 'utf8'});
}

test('successful demo publication requires all four reports from the current attempt', t => {
    const directory = workspace(t);
    for (const name of cases) report(directory, name, 1);
    report(directory, 'luma-playwright', 2);
    const partial = assemble(directory, 'success');
    assert.notEqual(partial.status, 0);
    assert.match(partial.stderr, /Successful demo matrix is missing reports from attempt 2/);
    assert.equal(fs.existsSync(path.join(directory, 'site')), false);

    for (const name of cases.filter(name => name !== 'luma-playwright')) report(directory, name, 2);
    const complete = assemble(directory, 'success');
    assert.equal(complete.status, 0, complete.stderr);
    const published = JSON.parse(fs.readFileSync(path.join(directory, 'site/publication.json'), 'utf8'));
    assert.deepEqual(published, {commit, cases, matrixResult: 'success'});
});

test('a failed demo matrix can publish only its validated current reports', t => {
    const directory = workspace(t);
    report(directory, 'luma-cypress', 1);
    report(directory, 'hyva-playwright', 2);
    const partial = assemble(directory, 'failure');
    assert.equal(partial.status, 0, partial.stderr);
    const published = JSON.parse(fs.readFileSync(path.join(directory, 'site/publication.json'), 'utf8'));
    assert.deepEqual(published, {commit, cases: ['hyva-playwright'], matrixResult: 'failure'});
    assert.match(fs.readFileSync(path.join(directory, 'site/index.html'), 'utf8'), /demo jobs failed/);
});

test('demo reinstall restores a removed spec and preserves existing user files', t => {
    const directory = workspace(t);
    const module = path.join(directory, 'src/app/code/Magefan/Blog');
    const helper = projectFile('bin/install-demo');
    const source = fs.readFileSync(helper, 'utf8');
    const blog = source.match(/local blog_sha=([a-f0-9]+)/)[1];
    const samples = source.match(/local samples_sha=([a-f0-9]+)/)[1];
    function write(file, contents, options) {
        fs.mkdirSync(path.dirname(file), {recursive: true});
        fs.writeFileSync(file, contents, options);
    }
    write(path.join(module, '.magelens-demo'), blog + '\n');
    write(path.join(directory, '.runtime/demo-samples-playwright'), samples + '\n');
    write(path.join(module, 'Test/Playwright/support.js'), 'user helper');
    write(path.join(module, 'Test/Playwright/custom.spec.js'), 'user spec');
    for (const [file, contents] of [
        ['Playwright/blog.spec.js', 'sample spec'],
        ['Playwright/support.js', 'sample helper'],
        ['MageLens/fixtures.cjs', 'shared sample fixtures']
    ]) write(path.join(directory, 'sample/Test', file), contents);

    const archive = path.join(directory, 'sample.tar.gz');
    execFileSync('tar', ['-czf', archive, '-C', directory, 'sample']);
    write(path.join(directory, 'commands/wget'), '#!/bin/sh\ncp "$SAMPLE_ARCHIVE" "$2"\n', {mode: 0o755});
    const result = spawnSync('bash', ['-euc', `
        source "$1"
        apply_demo_blog_patch() { :; }
        download_with_retry() { "$@"; }
        fail() { echo "$*" >&2; exit 1; }
        install_demo
    `, 'bash', helper], {
        cwd: directory, encoding: 'utf8',
        env: {...process.env, MAGELENS_RUNNER: 'playwright', SAMPLE_ARCHIVE: archive, PATH: `${directory}/commands:${process.env.PATH}`}
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(fs.readFileSync(path.join(module, 'Test/Playwright/blog.spec.js'), 'utf8'), 'sample spec');
    assert.equal(fs.readFileSync(path.join(module, 'Test/MageLens/fixtures.cjs'), 'utf8'), 'shared sample fixtures');
    assert.equal(fs.readFileSync(path.join(module, 'Test/Playwright/support.js'), 'utf8'), 'user helper');
    assert.equal(fs.readFileSync(path.join(module, 'Test/Playwright/custom.spec.js'), 'utf8'), 'user spec');
});
