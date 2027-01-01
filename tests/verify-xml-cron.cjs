// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {readJson} = require('@magelens/core/shared-coverage/v1/data');
const {projectFile} = require('./project-path.cjs');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {digest} = require('@magelens/core/istanbul-coverage/v1/artifacts');
const {readXmlJson} = require(projectFile('bin/xml-report/json.cjs'));

const report = readXmlJson('coverage/xml/coverage.json');
assert.equal(report.run, readJson('coverage/run.json').id);
const original = 'app/code/MageLens/Compatibility/etc/crontab.xml';
const file = report.files.find(item => item.path === original);
assert.ok(file, 'Missing original cron XML inventory');
assert.equal(file.sourceHash, digest(fs.readFileSync('src/' + original)));

function item(identity, line) {
    const declaration = file.declarations.find(entry => entry.path === identity);
    assert.ok(declaration, 'Missing cron declaration ' + identity);
    assert.equal(declaration.startLine, line);
    assert.equal(declaration.family, 'cron');
    return declaration;
}

function evidence(declaration, effect, outcome, ...tools) {
    const matches = declaration.evidence.filter(event => event.type === 'cron-' + effect && event.outcome === outcome);
    assert.ok(matches.length, `Missing ${effect} (${outcome}) on ${declaration.path}`);
    for (const match of matches) {
        assert.equal(match.run, report.run);
        assert.equal(match.area, 'crontab');
        assert.ok(report.requests.some(record => record.id === match.request && tools.includes(record.tool)));
    }
    return new Set(matches.map(event => event.request));
}

function effectsWithHits(declaration) {
    return report.requests.flatMap(request => request.events)
        .filter(event => event.id === declaration.id).map(({type, outcome, hits}) => [type, outcome, hits]);
}

const seeded = item('magelens_probe/magelens_probe', 9);
const seededSchedule = item('magelens_probe/magelens_probe#schedule', 10);
const failed = item('magelens_probe/magelens_failing_probe', 12);
const failedSchedule = item('magelens_probe/magelens_failing_probe#schedule', 13);
const untouched = item('magelens_probe/magelens_never_probe', 15);
const untouchedSchedule = item('magelens_probe/magelens_never_probe#schedule', 16);
const generated = item('magelens_generated_probe/magelens_generated_probe', 20);
const evaluated = item('magelens_generated_probe/magelens_generated_probe#schedule', 21);
const direct = item('magelens_magerun_probe/magelens_magerun_probe', 51);
const directNumeric = item('magelens_magerun_probe/456', 52);
const preferred = item('123/123', 55);
const numericSchedule = item('123/123#schedule', 56);
const virtual = item('123/0123', 58);
const leadingZeroSchedule = item('123/0123#schedule', 59);
const scoped = item('123/magelens_scoped_probe', 61);
const scopedSchedule = item('123/magelens_scoped_probe#schedule', 62);

const seededCommand = evidence(seeded, 'handler-entered', 'entered', 'magento');
assert.deepEqual(evidence(seeded, 'handler-completed', 'completed', 'magento'), seededCommand);
assert.deepEqual(evidence(failed, 'handler-entered', 'entered', 'magento'), seededCommand);
assert.deepEqual(evidence(failed, 'handler-completed', 'failed', 'magento'), seededCommand);
assert.deepEqual(effectsWithHits(failed), [
    ['cron-handler-entered', 'entered', 1],
    ['cron-handler-completed', 'failed', 1],
]);
assert.equal(failed.effectStates['cron-handler-entered'], 'covered');
const warmCommand = evidence(seeded, 'handler-entered', 'cache-only', 'magento');
assert.deepEqual(evidence(seeded, 'handler-completed', 'cache-only', 'magento'), warmCommand);
assert.ok([...warmCommand].every(command => !seededCommand.has(command)));
assert.equal(failed.effectStates['cron-handler-completed'], 'uncovered');
const generationCommand = evidence(evaluated, 'schedule-evaluated', 'observed', 'magento');
assert.ok([...generationCommand].every(command => !seededCommand.has(command)));
const generatedHandler = evidence(generated, 'handler-entered', 'entered', 'magento');
assert.deepEqual(evidence(generated, 'handler-completed', 'completed', 'magento'), generatedHandler);
const skippedGeneration = [...generatedHandler].filter(command => !generationCommand.has(command));
assert.equal(skippedGeneration.length, 1, 'Dispatch must run once before the generation interval expires');
const paths = [
    // The configured job has only its literal fallback overridden.
    ['configured', 25, 'covered'],
    ['nonmatching', 28, 'covered'],
    ['missing', 31, 'uncovered'],
    ['fallback', 35, 'uncovered'],
    ['displaced', 38, 'unmeasured'],
    ['empty', 41, 'uncovered'],
    ['replaced_missing', 44, 'unmeasured'],
    ['replaced_empty', 47, 'unmeasured'],
];
for (const [job, line, state] of paths) {
    const path = item('magelens_generated_probe/magelens_' + job + '#config_path', line);
    assert.equal(path.state, state, job);
    assert.equal(path.effectStates['cron-schedule-evaluated'], state);
    assert.equal(path.supported, state !== 'unmeasured');
    assert.equal(path.effective, path.supported);
    assert.equal(path.hits, state === 'covered' ? 2 : 0);
    assert.deepEqual(file.lines[line], {state, hits: path.hits});
    if (state === 'uncovered') {
        assert.deepEqual(path.evidence, []);
        assert.deepEqual(effectsWithHits(path), []);
        continue;
    }
    if (state === 'covered') {
        assert.deepEqual(evidence(path, 'schedule-evaluated', 'observed', 'magento'), generationCommand);
        assert.deepEqual(effectsWithHits(path), [['cron-schedule-evaluated', 'observed', 2]]);
        continue;
    }
    // Reading the effective job list proves displacement even on the dispatch
    // pass where the generation interval has not elapsed.
    const displaced = evidence(path, 'schedule-evaluated', 'displaced', 'magento', 'magerun');
    for (const command of [...generationCommand, ...skippedGeneration, ...seededCommand, ...warmCommand]) {
        assert.ok(displaced.has(command), job);
    }
    assert.deepEqual(effectsWithHits(path), [...displaced].map(() => ['cron-schedule-evaluated', 'displaced', 1]));
}
const sameExpression = item('magelens_interceptor_probe/magelens_cron_proceeded#config_path', 70);
assert.deepEqual(file.lines[70], {state: 'uncovered', hits: 0});
for (const line of [24, 34]) assert.deepEqual(file.lines[line], {state: 'unmeasured', hits: 0});
assert.equal(file.total, 33, 'Exclude the two ambiguous literals and three displaced paths');
const coveredHandlers = file.declarations.filter(entry => entry.binding.kind === 'handler' && entry.hits);
assert.equal(file.covered, coveredHandlers.length + 6, 'Four literal schedules and two configuration paths');
const directCommand = evidence(direct, 'handler-entered', 'entered', 'magerun');
assert.deepEqual(evidence(direct, 'handler-completed', 'completed', 'magerun'), directCommand);
assert.ok([...directCommand].every(command => !generationCommand.has(command)));
assert.equal(directNumeric.binding.method, 'Execute');
const numericDirectCommand = evidence(directNumeric, 'handler-entered', 'entered', 'magerun');
assert.deepEqual(evidence(directNumeric, 'handler-completed', 'completed', 'magerun'), numericDirectCommand);
assert.deepEqual(effectsWithHits(directNumeric), [
    ['cron-handler-entered', 'entered', 1],
    ['cron-handler-completed', 'completed', 1],
]);
assert.ok([...numericDirectCommand].every(command => !directCommand.has(command)));
assert.equal(preferred.binding.method, 'Execute');
const numericGeneration = evidence(numericSchedule, 'schedule-evaluated', 'observed', 'magento');
assert.deepEqual(evidence(leadingZeroSchedule, 'schedule-evaluated', 'observed', 'magento'), numericGeneration);
assert.deepEqual(evidence(scopedSchedule, 'schedule-evaluated', 'observed', 'magento'), numericGeneration);
const scopedDispatch = evidence(scoped, 'handler-entered', 'entered', 'magento');
assert.deepEqual(evidence(scoped, 'handler-completed', 'completed', 'magento'), scopedDispatch);
assert.equal([...scopedDispatch].filter(command => !numericGeneration.has(command)).length, 1,
    'The seeded scoped job must run in a separate command from schedule generation');
for (const declaration of [preferred, virtual]) {
    const entered = evidence(declaration, 'handler-entered', 'entered', 'magento');
    assert.deepEqual(evidence(declaration, 'handler-completed', 'completed', 'magento'), entered);
    assert.ok([...scopedDispatch].every(command => entered.has(command)));
}
for (const declaration of [seededSchedule, failedSchedule, untouched, untouchedSchedule, sameExpression]) {
    assert.equal(declaration.supported, true);
    assert.equal(declaration.state, 'uncovered');
    assert.equal(declaration.hits, 0);
    assert.deepEqual(declaration.evidence, []);
}
const skipped = item('magelens_interceptor_probe/magelens_cron_skipped', 66);
const proceeded = item('magelens_interceptor_probe/magelens_cron_proceeded', 69);
assert.deepEqual(skipped.evidence, []);
assert.equal(skipped.hits, 0);
assert.deepEqual(skipped.effectStates, {'cron-handler-entered': 'uncovered', 'cron-handler-completed': 'uncovered'});
assert.deepEqual(proceeded.effectStates, {'cron-handler-entered': 'covered', 'cron-handler-completed': 'covered'});
for (const tool of ['magento', 'magerun']) {
    const hits = report.requests.filter(request => request.tool === tool).flatMap(request => request.events)
        .filter(event => event.id === proceeded.id).map(({type, outcome, hits}) => [type, outcome, hits]);
    assert.deepEqual(hits, [
        ['cron-handler-entered', 'entered', 1],
        ['cron-handler-completed', 'completed', 1],
    ], tool);
}
console.log('Verified cron schedule evaluation, independent callback entry and completion, and original XML lines.');
