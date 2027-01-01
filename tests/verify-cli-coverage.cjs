// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {jsonReader} = require('@magelens/core/shared-coverage/v1/data');
const {projectFile} = require('./project-path.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {readXmlJson} = require(projectFile('bin/xml-report/json.cjs'));

const read = jsonReader('coverage');
const moduleRoot = 'app/code/MageLens/Compatibility';
const {id: run} = read('run.json');
const results = read('cli-results.json');
const php = read('php/coverage-summary.json');
const lines = read('php/line-coverage.json');
assert.equal(results.run, run);
assert.equal(php.run, run);
assert.equal(php.commands.length, results.commands);
assert.deepEqual([...new Set(php.commands.map(command => command.tool))].sort(), ['magento', 'magerun']);
const probe = `${moduleRoot}/Cli/Probe.php`;
const workerLine = fs.readFileSync(`src/${probe}`, 'utf8').split('\n').findIndex(line => line.includes('writeln(trim($value))')) + 1;
assert.equal(lines[probe][workerLine], 1, 'Missing forked worker coverage');
const jobs = `${moduleRoot}/Cli/Jobs.php`;
const source = fs.readFileSync(`src/${jobs}`, 'utf8').split('\n');
const hits = lines[jobs];
for (const fragment of ["getValue('magelens_probe/cron/enabled')", 'file_put_contents(self::marker',
    "$schedule->setMessages($this->config->getValue('magelens_probe/cron/magerun_message'))"]) {
    const line = source.findIndex(line => line.includes(fragment)) + 1;
    assert.ok(line && hits[line] === 1, `Missing CLI PHP coverage for ${fragment}`);
}

const xml = readXmlJson('coverage/xml/coverage.json');
assert.equal(xml.run, run);
const config = xml.files.find(file => file.path === `${moduleRoot}/etc/config.xml`);
const message = config.declarations.find(item => item.path === 'magelens_probe/cron/magerun_message');
assert.equal(message.state, 'covered');
// Only Jobs::runNamed reads this value. Its config event identifies the command that ran the handler.
const namedJobRecords = xml.requests.filter(record =>
    record.events.some(event => event.id === message.id && event.type === 'config-read'));
assert.equal(namedJobRecords.length, 1, 'Expected one command to read the named cron handler configuration');
const [namedJob] = namedJobRecords;
assert.equal(namedJob.tool, 'magerun', 'MageRun must execute the named cron handler');
assert.ok(php.commands.some(command => command.commandId === namedJob.id && command.tool === 'magerun' && command.run === run),
    'The named handler config read must match a current-run MageRun PHP record');
const enabled = config.declarations.find(item => item.path === 'magelens_probe/cron/enabled');
assert.equal(enabled.state, 'covered');
assert.equal(config.declarations.find(item => item.path === 'magelens_probe/cron/unused').state, 'uncovered');
assert.ok(xml.requests.some(record => record.tool === 'magento' && record.events.some(event => event.id === enabled.id)),
    'The cron config declaration must be hit by the CLI, during the current run');
const di = xml.files.find(file => file.path === `${moduleRoot}/etc/crontab/di.xml`);
const argument = di.declarations.find(item => item.family === 'arguments' && item.binding.argument === 'expected');
assert.equal(argument.areas.crontab.state, 'covered');
assert.ok(xml.requests.some(record => record.tool === 'magento' && record.events.some(event =>
    event.id === argument.id && event.type === 'argument-applied' && event.area === 'crontab')),
'The cron constructor argument must be attributed to its native CLI DI configuration');
console.log(`Verified the named cron handler in MageRun command ${namedJob.id} and native Magento cron and queue coverage.`);
