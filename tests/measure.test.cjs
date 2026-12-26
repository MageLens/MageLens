// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {DatabaseSync} = require('node:sqlite');
const {spawn} = require('node:child_process');
const {Worker} = require('node:worker_threads');
const {projectFile} = require('./project-path.cjs');
const {createMeasurer} = require(projectFile('bin/measure.cjs'));

// A prepared run directory and a measurer whose monotonic clock advances 250 ms per reading.
function measured(t, {pins = '', environment = {}} = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'magelens-measure-'));
    t.after(() => fs.rmSync(root, {recursive: true, force: true}));
    fs.mkdirSync(path.join(root, 'coverage/raw/php'), {recursive: true});
    fs.writeFileSync(path.join(root, 'coverage/raw/php/request.pcov'), 'x'.repeat(10));
    fs.writeFileSync(path.join(root, 'coverage/run.json'), JSON.stringify({id: 'fixture', runner: 'playwright', records: 'compressed'}));
    if (pins) fs.writeFileSync(path.join(root, 'dependencies.yaml'), pins);
    let ticks = 0n;
    let seconds = 0;
    const measurer = createMeasurer({directory: path.join(root, 'coverage'), root, environment, now: () => (ticks += 250_000_000n),
        clock: () => new Date(Date.UTC(2026, 10, 26) + 1000 * seconds++)});
    const query = sql => {
        const database = new DatabaseSync(path.join(root, 'coverage/report.sqlite'), {readOnly: true});
        try {
            return database.prepare(sql).all().map(row => ({...row}));
        } finally {
            database.close();
        }
    };
    return {root, measurer, query, send: events => events.forEach(event => measurer.handle(event))};
}

test('stages that start before the run is prepared are kept and written on the fly', t => {
    const run = measured(t);
    run.send(['start preparation', 'prepared']);
    assert.deepEqual(run.query('SELECT stage, duration_ms, outcome FROM measurement_stages ORDER BY sequence'), [
        {stage: 'run', duration_ms: null, outcome: 'running'}, {stage: 'preparation', duration_ms: null, outcome: 'running'}]);
    assert.deepEqual(run.query('SELECT collector, status FROM manifest'), [{collector: 'measurements', status: 'in_progress'}]);
    run.send(['end preparation', 'start warm-up']);
    assert.deepEqual(run.query('SELECT stage, sequence, duration_ms, outcome FROM measurement_stages ORDER BY sequence'), [{stage: 'run', sequence: 0, duration_ms: null, outcome: 'running'},
        {stage: 'preparation', sequence: 1, duration_ms: 250, outcome: 'passed'}, {stage: 'warm-up', sequence: 2, duration_ms: null, outcome: 'running'}]);
});

for (const [ending, outcome] of [[['finish 23'], 'failed'], [['finish 130'], 'interrupted'], [['finish 143'], 'interrupted'], [[], 'interrupted']]) {
    test(`a stage still running at ${ending[0] ?? 'the end of input'} is ${outcome}`, t => {
        const run = measured(t);
        run.send(['start preparation', 'prepared', 'end preparation', 'start browser-suite', ...ending]);
        if (!ending.length) run.measurer.finish();
        assert.deepEqual(run.query('SELECT stage, duration_ms, outcome FROM measurement_stages ORDER BY sequence'), [{stage: 'run', duration_ms: 1250, outcome},
            {stage: 'preparation', duration_ms: 250, outcome: 'passed'}, {stage: 'browser-suite', duration_ms: 250, outcome}]);
        assert.deepEqual(run.query('SELECT collector, status FROM manifest ORDER BY collector'), [
            {collector: 'js', status: 'not_collected'}, {collector: 'measurements', status: 'collected'}, {collector: 'php', status: 'not_collected'},
            {collector: 'template', status: 'not_collected'}, {collector: 'test-attribution', status: 'not_collected'}, {collector: 'xml', status: 'not_collected'}]);
    });
}

test('a run that ends before it is prepared writes no database', t => {
    const run = measured(t);
    run.send(['start preparation', 'finish 1']);
    assert.equal(fs.existsSync(path.join(run.root, 'coverage/report.sqlite')), false);
});

test('a database left in the run directory is not reused', t => {
    const run = measured(t);
    fs.writeFileSync(path.join(run.root, 'coverage/report.sqlite'), '');
    assert.throws(() => run.send(['prepared']), /exists before the run wrote its measurements/);
});

test('preparation waits for a read-only transaction opened before the schema is created', t => {
    const run = measured(t);
    const file = path.join(run.root, 'coverage/report.sqlite');
    const signal = new SharedArrayBuffer(4);
    const state = new Int32Array(signal);
    const reader = new Worker(`
        const {DatabaseSync} = require('node:sqlite');
        const {workerData: {file, signal}} = require('node:worker_threads');
        const state = new Int32Array(signal);
        Atomics.wait(state, 0, 0);
        const database = new DatabaseSync(file, {readOnly: true});
        database.exec('BEGIN; SELECT name FROM sqlite_schema');
        Atomics.store(state, 0, 2);
        Atomics.notify(state, 0);
        Atomics.wait(state, 0, 2, 300);
        database.close();
    `, {eval: true, workerData: {file, signal}});
    t.after(() => reader.terminate());
    const exec = DatabaseSync.prototype.exec;
    const first = t.mock.method(DatabaseSync.prototype, 'exec', function (sql) {
        first.mock.restore();
        Atomics.store(state, 0, 1);
        Atomics.notify(state, 0);
        assert.notEqual(Atomics.wait(state, 0, 1, 5000), 'timed-out');
        assert.equal(Atomics.load(state, 0), 2);
        return exec.call(this, sql);
    });
    run.send(['prepared', 'finish 0']);
    assert.deepEqual(run.query("SELECT status FROM manifest WHERE collector = 'measurements'"), [{status: 'collected'}]);
});

test('failed initialization leaves no partial schema and releases its write transaction', t => {
    const run = measured(t);
    let started = false;
    const measurer = createMeasurer({directory: path.join(run.root, 'coverage'), root: run.root, clock() {
        if (started) throw new Error('test initialization failure');
        started = true;
        return new Date();
    }});
    assert.throws(() => measurer.handle('prepared'), /test initialization failure/);
    assert.deepEqual(run.query('SELECT name FROM sqlite_schema'), []);
    const replacement = new DatabaseSync(path.join(run.root, 'coverage/report.sqlite'));
    try {
        replacement.exec('BEGIN IMMEDIATE; ROLLBACK');
    } finally {
        replacement.close();
    }
});

test('the environment holds the selection, container resources and pins, with unknown values as NULL', t => {
    const pins = fs.readFileSync(projectFile('dependencies.yaml'), 'utf8')
        .replace(/^COMPOSER_VERSION:.*$/m, "COMPOSER_VERSION: \t '2.11.4' # supported comment")
        .replace(/^HTML_VALIDATE_VERSION:.*$/m, 'HTML_VALIDATE_VERSION:   "11.24.0" # another comment')
        .replaceAll('\n', '\r\n');
    const run = measured(t, {environment: {MAGELENS_PLATFORM: 'mageos', MAGELENS_THEME: ''},
        pins});
    run.send(['prepared', 'finish 0']);
    const environment = Object.fromEntries(run.query('SELECT name, value FROM measurement_environment').map(row => [row.name, row.value]));
    assert.deepEqual(Object.fromEntries(Object.entries(environment).filter(([name]) => /^[a-z]/.test(name))), {
        commit: null, platform: 'mageos', theme: null, runner: 'playwright', 'php-records': 'compressed', 'container-architecture': os.arch(),
        'container-cpus': String(os.availableParallelism()), 'container-memory-bytes': String(os.totalmem())});
    assert.equal(environment.COMPOSER_VERSION, '2.11.4');
    const tools = require('@magelens/core/php-coverage/v1/composer.json').require;
    assert.equal(environment.PCOV_VERSION, tools['ext-pcov']);
    assert.equal(environment.PHP_CODE_COVERAGE_VERSION, tools['phpunit/php-code-coverage']);
    assert.equal(environment.HTML_VALIDATE_VERSION, '11.24.0');
    assert.ok(Object.keys(environment).every(name => !name.endsWith('_SHA256')));
});

test('sizes are measured at the end of the run and missing data is NULL, not 0', t => {
    const run = measured(t);
    const directory = path.join(run.root, 'coverage');
    fs.writeFileSync(path.join(directory, 'index.html'), '<html>coverage</html>');
    run.send(['prepared', 'finish 0']);
    const sizes = Object.fromEntries(run.query('SELECT name, bytes FROM measurement_sizes').map(row => [row.name, row.bytes]));
    assert.equal(sizes['raw-collection'], 10);
    assert.equal(sizes.coverage, 10 + ['report.sqlite', 'run.json', 'index.html']
        .reduce((total, file) => total + fs.statSync(path.join(directory, file)).size, 0));
    const empty = measured(t);
    fs.rmSync(path.join(empty.root, 'coverage/raw'), {recursive: true});
    empty.send(['prepared', 'finish 0']);
    assert.deepEqual(empty.query("SELECT bytes FROM measurement_sizes WHERE name = 'raw-collection'"), [{bytes: null}]);
});

test('events out of order are rejected', t => {
    const run = measured(t);
    assert.throws(() => run.send(['end preparation']), /not running/);
    run.send(['start preparation']);
    assert.throws(() => run.send(['start preparation']), /started twice/);
    assert.throws(() => run.send(['pause preparation']), /Unknown measurement event/);
});

test('the run stage passes only with exit code 0 and spans the whole run', t => {
    const run = measured(t);
    run.send(['start preparation', 'prepared', 'end preparation', 'finish 0']);
    assert.deepEqual(run.query("SELECT duration_ms, outcome FROM measurement_stages WHERE stage = 'run'"), [{duration_ms: 750, outcome: 'passed'}]);
    // A step outside every stage can fail the run while all stages passed.
    const failed = measured(t);
    failed.send(['start preparation', 'prepared', 'end preparation', 'finish 1']);
    assert.deepEqual(failed.query("SELECT stage, outcome FROM measurement_stages ORDER BY sequence"), [{stage: 'run', outcome: 'failed'}, {stage: 'preparation', outcome: 'passed'}]);
    // The measurements row is dated when it was completed, after the rows of collectors the run did not reach.
    assert.deepEqual(failed.query("SELECT m.generated_at > p.generated_at AS later FROM manifest m, manifest p WHERE m.collector = 'measurements' AND p.collector = 'php'"), [{later: 1}]);
});

test('the writer reports ready and exits after finish while its input stays open', async t => {
    const run = measured(t);
    const child = spawn(process.execPath, [projectFile('bin/measure.cjs')], {cwd: run.root, stdio: ['pipe', 'pipe', 'inherit']});
    t.after(() => child.kill());
    let output = '';
    child.stdout.on('data', data => output += data);
    child.stdin.write('start preparation\nprepared\nend preparation\nfinish 0\n');
    const code = await new Promise(resolve => child.on('exit', resolve));
    assert.equal(code, 0);
    assert.equal(output, 'ready\n');
    assert.deepEqual(run.query("SELECT status FROM manifest WHERE collector = 'measurements'"), [{status: 'collected'}]);
});
