// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

// Runs in the runner container, which provides Linux /proc: ./bin/runner node --test tests/verify-runner-suite.cjs
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawn, spawnSync} = require('node:child_process');

const script = path.resolve('bin/runner-suite');

function workspace(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'magelens-runner-suite-'));
    fs.mkdirSync(path.join(root, 'bin'));
    fs.mkdirSync(path.join(root, '.runtime'));
    fs.copyFileSync(script, path.join(root, 'bin/runner-suite'));
    const state = path.join(root, '.runtime/runner-suite');
    const suite = (...args) => spawnSync('bash', ['bin/runner-suite', ...args], {cwd: root, encoding: 'utf8', timeout: 60000});
    const started = [];
    t.after(() => {
        for (const pid of started) try { process.kill(pid, 'SIGKILL'); } catch {}
        fs.rmSync(root, {recursive: true, force: true});
    });
    return {root, state, suite, started};
}

const alive = pid => {
    try {
        return !fs.readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].startsWith('Z');
    } catch {
        return false;
    }
};

async function until(condition, message) {
    for (let attempt = 0; attempt < 100 && !condition(); attempt++) await new Promise(resolve => setTimeout(resolve, 100));
    assert.ok(condition(), message);
}

test('run passes input and exit status through and records the suite only while it runs', t => {
    const {root, state, suite} = workspace(t);
    const passed = spawnSync('bash', ['bin/runner-suite', 'run', 'bash', '-c', 'test -s .runtime/runner-suite && cat'],
        {cwd: root, input: 'request\n', encoding: 'utf8'});
    assert.equal(passed.status, 0, passed.stderr);
    assert.equal(passed.stdout, 'request\n');
    assert.equal(suite('run', 'bash', '-c', 'exit 23').status, 23);
    assert.equal(suite('run', 'bash', '-c', 'kill -TERM $$').status, 143);
    assert.equal(suite('run', 'timeout', '--signal=TERM', '--kill-after=1s', '1s', 'sleep', '5').status, 124);
    assert.equal(fs.existsSync(state), false);
});

test('stop ends every suite process, also detached, orphaned, started during the shutdown or without the marker, alone or combined', async t => {
    const {root, state, suite, started} = workspace(t);
    const pids = name => path.join(root, `${name}.pid`);
    const read = name => Number(fs.readFileSync(pids(name), 'utf8'));
    // Like a browser runner: Playwright starts Chrome in its own session, helpers ignore TERM,
    // a process starts another one when it receives TERM, and a parent may end before its child.
    const program = `
        const {spawn, spawnSync} = require('node:child_process');
        const fs = require('node:fs');
        const write = (name, pid) => fs.writeFileSync(${JSON.stringify(root)} + '/' + name + '.pid', String(pid));
        write('detached', spawn('sleep', ['300'], {detached: true, stdio: 'ignore'}).pid);
        write('stubborn', spawn('bash', ['-c', 'trap "" TERM; sleep 300 & echo $! > ' + ${JSON.stringify(pids('grandchild'))} + '; wait'], {stdio: 'ignore'}).pid);
        write('unmarked', spawn('env', ['-i', 'sleep', '300'], {stdio: 'ignore'}).pid);
        write('unmarkedDetached', spawn('setsid', ['env', '-i', 'sleep', '300'], {stdio: 'ignore'}).pid);
        spawnSync('bash', ['-c', 'sleep 300 > /dev/null 2>&1 & echo $! > ' + ${JSON.stringify(pids('orphan'))}]);
        spawnSync('bash', ['-c', 'env -i sleep 300 > /dev/null 2>&1 & echo $! > ' + ${JSON.stringify(pids('unmarkedOrphan'))}]);
        process.on('SIGTERM', () => {
            write('late', spawn('sleep', ['300'], {detached: true, stdio: 'ignore'}).pid);
            process.exit(0);
        });
        write('suite', process.pid);
        setInterval(() => {}, 1000);`;
    const wrapper = spawn('bash', ['bin/runner-suite', 'run', 'node', '-e', program], {cwd: root, stdio: 'ignore'});
    const ended = new Promise(resolve => wrapper.on('exit', code => resolve(code)));
    const names = ['suite', 'detached', 'stubborn', 'grandchild', 'unmarked', 'unmarkedDetached', 'orphan', 'unmarkedOrphan'];
    await until(() => names.every(name => fs.existsSync(pids(name)) && fs.readFileSync(pids(name), 'utf8')), 'The suite did not start');
    const processes = names.map(read);
    started.push(...processes);
    const [, recordedWrapper, , recordedSession] = fs.readFileSync(state, 'utf8').trim().split(' ').map(Number);
    assert.equal(recordedWrapper, wrapper.pid, 'The record names the wrapper');
    assert.equal(recordedSession, processes[0], 'The suite leads the recorded session');
    for (const pid of processes) assert.ok(alive(pid), `Process ${pid} must run before stop`);

    const leftover = suite('check');
    assert.equal(leftover.status, 1);
    assert.match(leftover.stderr, /still running in the runner container:/);
    assert.match(leftover.stderr, new RegExp(`process ${processes[0]}: node -e`));
    assert.match(leftover.stderr, /\.\/bin\/runner bash bin\/runner-suite stop/);

    const stopped = suite('stop');
    assert.equal(stopped.status, 0, stopped.stderr);
    assert.equal(stopped.stderr, '');
    assert.equal(await ended, 0, 'The suite ended through its TERM handler');
    const late = read('late');
    started.push(late);
    for (const pid of [...processes, late]) assert.equal(alive(pid), false, `Process ${pid} survived stop`);
    assert.equal(fs.existsSync(state), false);
    assert.equal(suite('check').status, 0);
});

test('a marked process without a record still counts as a running suite', async t => {
    const {state, suite, started} = workspace(t);
    // An interrupt can reach the host before the record is written.
    const process = spawn('sleep', ['300'], {env: {...globalThis.process.env, MAGELENS_RUNNER_SUITE: '1'}, stdio: 'ignore'});
    started.push(process.pid);
    await until(() => alive(process.pid), 'The process did not start');
    const check = suite('check');
    assert.equal(check.status, 1);
    assert.match(check.stderr, new RegExp(`process ${process.pid}: sleep 300`));
    assert.equal(suite('stop').status, 0);
    await until(() => !alive(process.pid), 'stop must end the marked process');
    assert.equal(fs.existsSync(state), false);
});

test('a suite process that outlives a passing command keeps the record until stop', async t => {
    const {root, state, suite, started} = workspace(t);
    const pid = path.join(root, 'leftover.pid');
    const result = suite('run', 'bash', '-c', `sleep 300 > /dev/null 2>&1 & echo $! > ${pid}`);
    assert.equal(result.status, 0, result.stderr);
    const leftover = Number(fs.readFileSync(pid, 'utf8'));
    started.push(leftover);
    assert.ok(fs.existsSync(state), 'The record stays while a suite process runs');
    const check = suite('check');
    assert.equal(check.status, 1);
    assert.match(check.stderr, new RegExp(`process ${leftover}: sleep 300`));
    assert.equal(suite('stop').status, 0);
    await until(() => !alive(leftover), 'stop must end the leftover process');
    assert.equal(fs.existsSync(state), false);
});

test('a record from another container start or of an ended wrapper is stale', t => {
    const {state, suite, started} = workspace(t);
    const boot = fs.readFileSync('/proc/1/stat', 'utf8').split(') ')[1].split(' ')[19];
    // Processes whose IDs the stale record names as wrapper and session.
    const other = spawn('bash', ['-c', 'sleep 300 & wait'], {stdio: 'ignore'});
    started.push(other.pid);
    const session = spawn('setsid', ['sleep', '300'], {stdio: 'ignore'});
    started.push(session.pid);
    fs.writeFileSync(state, `0 ${other.pid} 0 ${session.pid}\n`);
    const check = suite('check');
    assert.equal(check.status, 0, check.stderr);
    assert.equal(fs.existsSync(state), false, 'check removes a stale record');
    fs.writeFileSync(state, `0 ${other.pid} 0 ${session.pid}\n`);
    assert.equal(suite('stop').status, 0);
    assert.ok(alive(other.pid) && alive(session.pid), 'stop must not signal processes of a record from another container start');
    assert.equal(fs.existsSync(state), false);
    // This container, but the wrapper ID now belongs to a process that started at another time.
    const child = Number(fs.readFileSync(`/proc/${other.pid}/task/${other.pid}/children`, 'utf8').trim());
    fs.writeFileSync(state, `${boot} ${other.pid} 0\n`);
    assert.equal(suite('check').status, 0);
    fs.writeFileSync(state, `${boot} ${other.pid} 0\n`);
    assert.equal(suite('stop').status, 0);
    assert.ok(alive(child), 'stop must not signal descendants of a reused wrapper ID');
    fs.writeFileSync(state, `${boot} 999999 1 999999\n`);
    assert.equal(suite('check').status, 0, 'a record of an ended wrapper and session is stale');
    assert.equal(suite('stop').status, 0, 'stop without a suite does nothing');
});
