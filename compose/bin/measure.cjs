// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

// Writes the measurements of a coverage run into coverage/report.sqlite while the run goes on
// (./bin/run-coverage --measure). It is the only writer of the measurement tables: run-coverage
// sends one event per line on standard input and this process takes the time when it arrives.
//   start <stage>                 a stage begins
//   end <stage> [exit code]       it ends: passed, or failed (interrupted) for a non-zero code
//   prepared                      coverage/run.json exists: create the database, write what is buffered
//   stop <exit code>              the run stops before its cleanup; stages still running failed (or were interrupted)
//   finish <exit code>            the run ends; stages still running failed (or were interrupted)
// End of input without `finish` means the run was interrupted. The stage `run` spans from the
// writer's start to `finish` and takes the run's outcome from the exit code.
const {readJson} = require('@magelens/core/shared-coverage/v1/data');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const {execFileSync} = require('node:child_process');
const {interruptedExit} = require('@magelens/core/coverage-command/v1');
const {DatabaseSync} = require('node:sqlite');
const {commitSha, schemaVersion, collectors} = require('./report-database.cjs');

const scope = 'Durations and outcomes of the run stages, the environment and the size of the collected data (tables measurement_environment, measurement_stages, measurement_sizes).';

function bytes(target, excluded) {
    if (excluded?.has(target)) return null;
    let stat;
    try {
        stat = fs.lstatSync(target);
    } catch (error) {
        if (error.code === 'ENOENT') return null;
        throw error;
    }
    if (!stat.isDirectory()) return stat.size;
    return fs.readdirSync(target).reduce((total, name) => total + (bytes(path.join(target, name), excluded) ?? 0), 0);
}

function pins(root) {
    const file = path.join(root, 'dependencies.yaml');
    if (!fs.existsSync(file)) return [];
    const output = execFileSync('bash', ['-c', 'source "$3" && source "$1" && configure_dependencies "$2" --print-pins',
        'magelens-pins', path.join(__dirname, 'dependencies'), file, require.resolve('@magelens/core/dependency-config/v1')], {encoding: 'utf8'});
    const configured = output.trimEnd().split('\n').map(line => line.split('='));
    const tools = require('@magelens/core/php-coverage/v1/composer.json').require;
    return [...configured, ['PCOV_VERSION', tools['ext-pcov']], ['PHP_CODE_COVERAGE_VERSION', tools['phpunit/php-code-coverage']]];
}

function createMeasurer({directory = 'coverage', root = '.', environment = process.env, now = () => process.hrtime.bigint(), clock = () => new Date()} = {}) {
    const file = path.join(directory, 'report.sqlite');
    const stages = new Map();
    let database = null;
    let sequence = 0;
    let run = null;

    const write = stage => database?.prepare('INSERT INTO measurement_stages VALUES (?, ?, ?, ?, ?) ON CONFLICT (stage) DO UPDATE SET duration_ms = excluded.duration_ms, outcome = excluded.outcome')
        .run(stage.name, stage.sequence, stage.startedAt, stage.durationMs, stage.outcome);
    const manifest = (collector, status, scopeText) => database.prepare('INSERT INTO manifest VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (collector) DO UPDATE SET status = excluded.status, generated_at = excluded.generated_at')
        .run(collector, schemaVersion, run.id, clock().toISOString(), commitSha(root), status, scopeText, '[]', '[]');

    function prepared() {
        run = readJson(path.join(directory, 'run.json'));
        const configuredPins = pins(root);
        if (fs.existsSync(file)) throw new Error(`${file} exists before the run wrote its measurements`);
        database = new DatabaseSync(file);
        try {
            database.exec('PRAGMA busy_timeout = 10000; BEGIN IMMEDIATE');
            database.exec(fs.readFileSync(path.join(__dirname, 'report-schema.sql'), 'utf8'));
            manifest('measurements', 'in_progress', scope);
            const addEnvironment = database.prepare('INSERT INTO measurement_environment VALUES (?, ?)');
            for (const [name, value] of [
                ['commit', commitSha(root)], ['platform', environment.MAGELENS_PLATFORM || null], ['theme', environment.MAGELENS_THEME || null],
                ['runner', run.runner || null], ['php-records', run.records || null], ['container-architecture', os.arch()], ['container-cpus', String(os.availableParallelism())],
                ['container-memory-bytes', String(os.totalmem())], ...configuredPins
            ]) addEnvironment.run(name, value);
            for (const stage of stages.values()) write(stage);
            database.exec('COMMIT');
        } catch (error) {
            database.close();
            database = null;
            throw error;
        }
    }

    function start(name) {
        if (stages.has(name)) throw new Error(`Stage ${name} started twice`);
        const stage = {name, sequence: sequence++, startedAt: clock().toISOString(), began: now(), durationMs: null, outcome: 'running'};
        stages.set(name, stage);
        write(stage);
    }

    function end(name, outcome = 'passed') {
        const stage = stages.get(name);
        if (!stage || stage.outcome !== 'running') throw new Error(`Stage ${name} is not running`);
        Object.assign(stage, {durationMs: Number(now() - stage.began) / 1e6, outcome});
        write(stage);
    }

    const failure = code => code === null || interruptedExit(code) ? 'interrupted' : 'failed';

    function stop(code = null) {
        const outcome = failure(code);
        for (const stage of stages.values()) if (stage.outcome === 'running' && stage.name !== 'run') end(stage.name, outcome);
    }

    function finish(code = null) {
        const outcome = failure(code);
        stop(code);
        end('run', code === 0 ? 'passed' : outcome);
        if (!database) return;
        database.exec('BEGIN');
        const addSize = database.prepare('INSERT INTO measurement_sizes VALUES (?, ?)');
        addSize.run('raw-collection', bytes(path.join(directory, 'raw')));
        addSize.run('coverage', null);
        // Collectors the run never reached keep a row, so readers can tell missing data from uncovered code.
        for (const collector of collectors) {
            database.prepare("INSERT INTO manifest SELECT ?, schema_version, run_id, generated_at, commit_sha, 'not_collected', ?, '[]', '[]' FROM manifest WHERE collector = 'measurements' ON CONFLICT DO NOTHING")
                .run(collector, 'Not collected: the run ended before its reports were generated.');
        }
        manifest('measurements', 'collected', scope);
        // Count the pages that will be committed, including any allocated by the size row.
        // The on-disk database size can still be stale, and the SQLite sidecars are transient.
        const excluded = new Set(['', '-journal', '-wal', '-shm'].map(suffix => file + suffix));
        const artifacts = bytes(directory, excluded);
        const {page_size: pageSize} = database.prepare('PRAGMA page_size').get();
        const countPages = database.prepare('PRAGMA page_count');
        const updateSize = database.prepare("UPDATE measurement_sizes SET bytes = ? WHERE name = 'coverage'");
        let pages;
        do {
            pages = countPages.get().page_count;
            updateSize.run(artifacts + pages * pageSize);
        } while (countPages.get().page_count !== pages);
        database.exec('COMMIT');
        database.close();
    }

    start('run');
    return {
        handle(line) {
            const [event, argument, code] = line.trim().split(/\s+/);
            if (event === 'start') start(argument);
            else if (event === 'end') end(argument, code === undefined || Number(code) === 0 ? 'passed' : failure(Number(code)));
            else if (event === 'prepared') prepared();
            else if (event === 'stop') stop(Number(argument));
            else if (event === 'finish') return finish(Number(argument)), true;
            else if (event) throw new Error(`Unknown measurement event: ${line}`);
            return false;
        },
        finish
    };
}

if (require.main === module) {
    const measurer = createMeasurer();
    let finished = false;
    const lines = readline.createInterface({input: process.stdin});
    lines.on('line', line => {
        if (finished) return;
        finished = measurer.handle(line);
        // Exit without waiting for the end of input: a child process may still hold the FIFO open.
        if (finished) {
            lines.close();
            process.stdin.destroy();
        }
    });
    console.log('ready');
    lines.on('close', () => {
        if (!finished) measurer.finish();
    });
}

module.exports = {createMeasurer};
