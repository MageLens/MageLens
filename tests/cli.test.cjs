// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {readJson} = require('@magelens/core/shared-coverage/v1/data');
const {suite} = require('./cli-fixture.cjs');
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');

test('native cron proof uses the verified Core archive outside the runner volume', t => {
    const {root, write} = suite(t);
    const {dependencyFixture, seedHostTools} = require('@magelens/core/coverage-command/v1/contract');
    const {projectFile} = require('./project-path.cjs');
    const {configured, select, yaml} = dependencyFixture(projectFile());
    const {digest} = seedHostTools(root, configured('CORE_VERSION'));
    write('dependencies.yaml', select(yaml, {CORE_SHA512: digest}));
    write('bin/dependencies', fs.readFileSync(projectFile('bin/dependencies')));
    write('bin/wget', '#!/bin/sh\nexit 1\n');
    fs.chmodSync(path.join(root, 'bin/wget'), 0o755);
    const options = {cwd: root, encoding: 'utf8', env: {...process.env, NODE_PATH: '', TMPDIR: root,
        PATH: path.join(root, 'bin') + path.delimiter + process.env.PATH, XDG_CACHE_HOME: root}};
    for (const file of ['project-path.cjs', 'verify-cron-native.cjs', 'host-node'])
        write('tests/' + file, fs.readFileSync(path.join(__dirname, file)));
    write('src/app/code/MageLens/Compatibility/Test/Cli/compatibility.test.cjs', `
const {test, magento, magerun} = require('../../../../../../../cli/support.cjs');
test('Magento cron job', () => magento(['cron:run']));
test('MageRun cron job', () => magerun(['sys:cron:run', 'probe']));
`);
    write('bin/application-compose', '#!/usr/bin/env bash\nprintf "%s\\n" "$*" >> commands\n');
    fs.chmodSync(path.join(root, 'bin/application-compose'), 0o755);
    const result = spawnSync('bash', ['tests/host-node', 'tests/verify-cron-native.cjs'], options);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /PASS native Magento cron job\nPASS native MageRun cron job/);
    const commands = fs.readFileSync(path.join(root, 'commands'), 'utf8');
    assert.match(commands, /php bin\/magento .* cron:run\n/);
    assert.match(commands, /php bin\/n98-magerun2.phar .* sys:cron:run probe\n/);
    assert.ok(!fs.existsSync(path.join(root, 'node_modules')));
    assert.deepEqual(fs.readdirSync(root).filter(name => name.startsWith('core-node.')), []);
});

test('CLI relay preserves arguments and routes runner-independent specs through the same PHP executor', t => {
    const fixture = suite(t);
    fixture.write('bin/n98-magerun2', '#!/bin/bash\n[[ "$MAGELENS_MAGERUN_PREPARE" == 1 ]]\n');
    fs.chmodSync(path.join(fixture.root, 'bin/n98-magerun2'), 0o755);
    fixture.write('src/app/code/Example/Module/etc/module.xml', '<module name="Example_Module"/>');
    fixture.write('src/app/code/Example/Module/Test/Cli/example.test.cjs', `
const assert = require('node:assert/strict');
const {isCoverageId} = require('@magelens/core/browser-suite/v1/browser');
const {test, magento} = require('../../../../../../../cli/support.cjs');
test('module command', async () => {
    const args = ['cron:run', '--group=example', 'literal spaces " and $'];
    const result = await magento(args, {timeout: 7500});
    const {attempt, ...request} = JSON.parse(result.stdout);
    assert.ok(isCoverageId(attempt));
    assert.deepEqual(request, {run: 'a'.repeat(32), tool: 'magento', args, timeout: 7500});
    process.stdout.write('Test diagnostics go to stderr.\\n');
});
`);
    fixture.write('cli/e2e/example.test.cjs', `
const assert = require('node:assert/strict');
const {test, magerun} = require('../support.cjs');
test('MageRun command', async () => {
    const args = ['sys:cron:run', 'example_job'];
    const result = await magerun(args, {expectedExitCode: 2});
    assert.equal(result.code, 2);
    assert.deepEqual(JSON.parse(result.stdout).args, args);
});
`);
    fixture.write('coverage.config.json', JSON.stringify({vendorRoots: ['vendor/acme/module-orders']}));
    fixture.write('src/vendor/acme/module-orders/Test/Cli/orders.test.cjs', `
const {test, magento} = require(process.cwd() + '/cli/support.cjs');
test('vendor command', () => magento(['list']));
`);
    const result = fixture.run();
    assert.equal(result.status, 0, result.stderr || result.error?.message);
    assert.match(result.stderr, /Test diagnostics go to stderr/);
    assert.equal(result.stdout, '');
    const results = fixture.results();
    assert.equal(results.totalPassed, 3);
    assert.equal(results.commands, 3);
});

test('each CLI test is one attempt and its commands carry that attempt', t => {
    const fixture = suite(t);
    fixture.write('cli/e2e/attempts.test.cjs', `
const fs = require('node:fs');
const {test, magento} = require('../support.cjs');
const sent = [];
test('runs two commands', async () => {
    sent.push(JSON.parse((await magento(['list'])).stdout).attempt);
    sent.push(JSON.parse((await magento(['cache:status'])).stdout).attempt);
});
test('fails after a command', async () => {
    sent.push(JSON.parse((await magento(['list'])).stdout).attempt);
    fs.writeFileSync('coverage/sent.json', JSON.stringify(sent));
    throw new Error('expected failure');
});
`);
    const result = fixture.run();
    assert.equal(result.status, 1, result.stderr || result.error?.message);
    const sent = readJson(path.join(fixture.root, 'coverage/sent.json'));
    assert.equal(sent[0], sent[1]);
    assert.notEqual(sent[1], sent[2]);
    const attempts = fs.readdirSync(path.join(fixture.root, 'coverage/raw/attempts'))
        .map(file => readJson(path.join(fixture.root, 'coverage/raw/attempts', file)));
    assert.deepEqual(attempts.map(attempt => [attempt.id, attempt.runner, attempt.spec, attempt.test, attempt.retry, attempt.outcome]).sort(),
        [[sent[0], 'cli', 'cli/e2e/attempts.test.cjs', ['runs two commands'], 0, 'passed'],
            [sent[2], 'cli', 'cli/e2e/attempts.test.cjs', ['fails after a command'], 0, 'failed']].sort());
    assert.ok(attempts.every(attempt => attempt.run === 'a'.repeat(32) && attempt.finishedAt));
});

test('a command that its test did not wait for keeps that test attempt', t => {
    const fixture = suite(t);
    fixture.write('cli/e2e/unawaited.test.cjs', `
const fs = require('node:fs');
const {test, magento} = require('../support.cjs');
const sent = [];
const record = result => sent.push(JSON.parse(result.stdout).attempt);
test('fails while a second command is queued', async () => {
    magento(['list']);
    magento(['cache:status']).then(record);
    throw new Error('fails before its commands finish');
});
test('runs next', async () => {
    record(await magento(['list']));
    fs.writeFileSync('coverage/sent.json', JSON.stringify(sent));
});
`);
    assert.equal(fixture.run().status, 1);
    const sent = readJson(path.join(fixture.root, 'coverage/sent.json'));
    const attempts = Object.fromEntries(fs.readdirSync(path.join(fixture.root, 'coverage/raw/attempts'))
        .map(file => readJson(path.join(fixture.root, 'coverage/raw/attempts', file)))
        .map(attempt => [attempt.test[0], attempt]));
    assert.deepEqual(sent, [attempts['fails while a second command is queued'].id, attempts['runs next'].id]);
    assert.deepEqual([attempts['fails while a second command is queued'].outcome, attempts['runs next'].outcome], ['failed', 'passed']);
});

test('a command chained after an unawaited command keeps the attempt of the test that started the chain', t => {
    const fixture = suite(t);
    fixture.write('cli/e2e/chain.test.cjs', `
const fs = require('node:fs');
const {test, magento} = require('../support.cjs');
const sent = {};
const record = name => result => { sent[name] = JSON.parse(result.stdout).attempt; };
test('starts a chain', () => {
    magento(['list']).then(record('first')).then(() => magento(['cache:status'])).then(record('chained'));
});
test('runs next', async () => {
    record('next')(await magento(['list']));
    // The chained command is sent once the first one has answered; wait for it, bounded.
    for (let wait = 0; !sent.chained && wait < 150; wait++) await new Promise(resolve => setTimeout(resolve, 20));
    fs.writeFileSync('coverage/sent.json', JSON.stringify(sent));
});
`);
    assert.equal(fixture.run().status, 0);
    const sent = readJson(path.join(fixture.root, 'coverage/sent.json'));
    const attempts = Object.fromEntries(fs.readdirSync(path.join(fixture.root, 'coverage/raw/attempts'))
        .map(file => readJson(path.join(fixture.root, 'coverage/raw/attempts', file)))
        .map(attempt => [attempt.test[0], attempt.id]));
    assert.deepEqual(sent, {first: attempts['starts a chain'], chained: attempts['starts a chain'], next: attempts['runs next']});
});

test('CLI relay keeps projects without CLI specs working and rejects a spec that registers no tests', t => {
    const fixture = suite(t);
    const empty = fixture.run();
    assert.equal(empty.status, 0, empty.stderr || empty.error?.message);
    assert.equal(fixture.results().totalTests, 0);
    fixture.write('cli/e2e/skipped.test.cjs', "");
    const missing = fixture.run();
    assert.equal(missing.status, 1, missing.stderr || missing.error?.message);
    assert.match(missing.stderr, /registered no tests/);
});

test('CLI coverage verifier requires handler evidence from MageRun even when PHP shows a hit', t => {
    const {root, write} = suite(t);
    const run = 'a'.repeat(32);
    const moduleRoot = 'app/code/MageLens/Compatibility';
    const probe = `${moduleRoot}/Cli/Probe.php`;
    const jobs = `${moduleRoot}/Cli/Jobs.php`;
    write(`src/${probe}`, 'writeln(trim($value))');
    write(`src/${jobs}`, [
        "getValue('magelens_probe/cron/enabled')",
        'file_put_contents(self::marker',
        "$schedule->setMessages($this->config->getValue('magelens_probe/cron/magerun_message'))",
    ].join('\n'));
    write('coverage/cli-results.json', JSON.stringify({run, commands: 2}));
    write('coverage/php/coverage-summary.json', JSON.stringify({run, commands: [
        {run, commandId: 'native', tool: 'magento'}, {run, commandId: 'named', tool: 'magerun'},
    ]}));
    write('coverage/php/line-coverage.json', JSON.stringify({[probe]: {1: 1}, [jobs]: {1: 1, 2: 1, 3: 1}}));
    const files = [
        {path: `${moduleRoot}/etc/config.xml`, declarations: [
            {path: 'magelens_probe/cron/magerun_message', id: 'message', state: 'covered'},
            {path: 'magelens_probe/cron/enabled', id: 'enabled', state: 'covered'},
            {path: 'magelens_probe/cron/unused', state: 'uncovered'},
        ]},
        {path: `${moduleRoot}/etc/crontab/di.xml`, declarations: [
            {family: 'arguments', binding: {argument: 'expected'}, id: 'expected', areas: {crontab: {state: 'covered'}}},
        ]},
    ];
    const native = {id: 'native', tool: 'magento', events: [
        {id: 'enabled'}, {id: 'expected', type: 'argument-applied', area: 'crontab'},
    ]};
    const message = {id: 'message', type: 'config-read'};
    const verify = requests => {
        write('coverage/xml/coverage.json', JSON.stringify({run, files, requests}));
        return spawnSync(process.execPath, [path.join(__dirname, 'verify-cli-coverage.cjs')], {cwd: root, encoding: 'utf8'});
    };
    const nativeOnly = verify([{...native, events: [...native.events, message]}]);
    assert.equal(nativeOnly.status, 1);
    assert.match(nativeOnly.stderr, /MageRun must execute the named cron handler/);
    const covered = verify([native, {id: 'named', tool: 'magerun', events: [message]}]);
    assert.equal(covered.status, 0, covered.stderr);
});

test('CLI relay prepares the Mark Shust cache only when a spec invokes MageRun', t => {
    const fixture = suite(t);
    const native = `
const {test, magento, magerun} = require('../support.cjs');
test('native command', () => magento(['list']));
`;
    fixture.write('cli/e2e/example.test.cjs', native);
    const nativeOnly = fixture.run();
    assert.equal(nativeOnly.status, 0, nativeOnly.stderr);
    fixture.write('cli/e2e/example.test.cjs', native + `
test('named command', () => magerun(['sys:cron:run', 'example_job'], {expectedExitCode: 2}));
`);
    const outdated = fixture.run();
    assert.equal(outdated.status, 125, outdated.stderr || outdated.error?.message);
    assert.match(outdated.stderr, /Rerun .\/install\.sh/);
    fixture.write('bin/n98-magerun2', '#!/bin/bash\n[[ "$MAGELENS_MAGERUN_PREPARE" == 1 ]] && touch prepared\n');
    fs.chmodSync(path.join(fixture.root, 'bin/n98-magerun2'), 0o755);
    const result = fixture.run();
    assert.equal(result.status, 0, result.stderr);
    assert.ok(fs.existsSync(path.join(fixture.root, 'prepared')));
});

for (const [failure, execution, exit] of [
    ['unavailable PHP executor', 'process.exit(17)', 17],
    ['missing response', '', 2],
    ['unterminated frame', "process.stdout.write(JSON.stringify({code:0,stdout:'',stderr:''}))", 2],
    ...[0x00, 0x0d, 0xff].map(byte => [`frame ending in byte ${byte} instead of LF`,
        `process.stdout.write(JSON.stringify({code:0,stdout:'',stderr:''})); process.stdout.write(Buffer.from([${byte}]))`, 2]),
    ['malformed JSON', "console.log('not json')", 2],
    ['NUL-prefixed frame', "process.stdout.write('\\0'); console.log(JSON.stringify({code:0,stdout:'',stderr:''}))", 2],
    ['invalid UTF-8', `process.stdout.write('{"code":0,"stdout":"'); process.stdout.write(Buffer.from([255])); console.log('","stderr":""}')`, 2],
    ['forged close frame', "console.log(JSON.stringify({code:0,stdout:'',stderr:''}) + '\\rcomplete')", 2],
    ['incomplete response', "console.log(JSON.stringify({code:0}))", 2],
    ['timed out command', "console.log(JSON.stringify({code:124,stdout:'',stderr:''}))", 124],
    ['interrupted command', "console.log(JSON.stringify({code:143,stdout:'',stderr:''}))", 143],
    ['extra response', "console.log(JSON.stringify({code:0,stdout:'',stderr:''})); console.log('extra')", 2]
]) test('command relay cannot complete after ' + failure, t => {
    const fixture = suite(t);
    fixture.write('cli/e2e/command.test.cjs', `
const {test, magento} = require('../support.cjs');
test('real command', () => magento(['list']));
`);
    fixture.write('bin/fixture.cjs', execution);
    const child = fixture.run();
    assert.equal(child.status, exit, child.stderr || child.error?.message);
    const report = fixture.results();
    assert.equal(report.status, exit === 143 ? 'interrupted' : 'infrastructure');
    assert.equal(report.nativeExitCode, undefined);
    assert.ok(report.infrastructureError);
});

test('the PHP wire encoding preserves Unicode stdout and escaped delimiters', t => {
    const fixture = suite(t);
    fixture.write('cli/e2e/command.test.cjs', `
const {test, magento} = require('../support.cjs');
test('Unicode output', async () => {
    const response = await magento(['list']);
    require('node:assert/strict').equal(response.stdout, '✓\\r\\n\\0');
});
`);
    fixture.write('bin/fixture.cjs', String.raw`console.log('{"code":0,"stderr":"","stdout":"\\u2713\\r\\n\\u0000"}')`);
    const child = fixture.run();
    assert.equal(child.status, 0, child.stderr || child.error?.message);
    assert.equal(fixture.results().commands, 1);
});

test('a late PHP command cannot publish even when a test caught its rejection', t => {
    const fixture = suite(t);
    fixture.write('cli/e2e/commands.test.cjs', `
const {test, magento} = require('../support.cjs');
test('genuine failure', async () => { await magento(['list']); throw new Error('ordinary assertion'); });
test('detached', () => {
    magento(['list']).then(() => magento(['break'])).catch(() => {});
});
`);
    fixture.write('bin/fixture.cjs', `
const request = JSON.parse(require('node:fs').readFileSync(0,'utf8'));
if (request.args[0] === 'break') process.exit(125);
console.log(JSON.stringify({code:0,stdout:'',stderr:''}));
`);
    const child = fixture.run();
    assert.equal(child.status, 125, child.stderr || child.error?.message);
    const report = fixture.results();
    assert.equal(report.status, 'infrastructure');
    assert.equal(report.commands, 2);
    assert.equal(report.totalFailed, 1);
    assert.match(child.stderr, /ordinary assertion/);
    assert.match(child.stderr, /125/);
});
