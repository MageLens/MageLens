// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const {spawnSync} = require('node:child_process');

function runImageProbe(script, timeout, failedPulls) {
    return spawnSync('bash', ['-c', `
        count=0
        sleep() { :; }
        docker() {
            [[ $# == 2 && $1 == pull && $2 == "$PLAYWRIGHT_RUNNER_IMAGE" ]] || return 97
            echo pull
            count=$((count + 1))
            (( count > ${failedPulls} ))
        }
        ${script}
    `], {encoding: 'utf8', timeout});
}

for (const [name, failure, failedPulls, attempts] of [
    ['pulls the pinned image once', '', 0, 1],
    ['recovers from a temporary pull failure', '', 1, 2],
    ['stops before pulling without Buildx', 'builder', 0, 0],
    ['blocks on persistent pull failures', 'image', 4, 4],
    ['never retries a mount or network failure', 'network', 0, 1]
]) {
    test(`host probe ${name}`, () => {
        const calls = [];
        let report;
        const fakeProcess = {platform: 'linux', arch: 'x64', env: {RUNNER_OS: 'Linux', GITHUB_SHA: 'candidate'}};
        vm.runInNewContext(fs.readFileSync(require.resolve('./ci/probe.cjs'), 'utf8'), {
            process: fakeProcess, console: {log() {}}, require(name) {
                if (name === 'node:fs') return {mkdirSync() {}, writeFileSync(file, text) {report = JSON.parse(text);}};
                if (name === 'node:os') return {release: () => 'test', totalmem: () => 16 * 2 ** 30};
                if (name === 'node:child_process') return {spawnSync(command, args, options) {
                    calls.push({command, args: [...args], timeout: options.timeout});
                    if (args.some(arg => arg.includes('docker pull'))) return runImageProbe(args[1], options.timeout, failedPulls);
                    const network = args.includes('tests/ci/probe-linux-containers.sh');
                    return {status: failure === 'builder' && args[0] === 'buildx' || failure === 'network' && network ? 1 : 0,
                        stdout: command === 'docker' && args[0] === 'info' ? 'linux/x86_64\n' : 'ok\n'};
                }};
                throw new Error(`Unexpected dependency: ${name}`);
            }
        });
        const image = calls.find(call => call.args.some(arg => arg.includes('docker pull')));
        if (failure === 'builder') assert.equal(image, undefined);
        else assert.equal(image.timeout, 300000);
        assert.equal(report.checks['probe-image']?.output.match(/^pull$/gm)?.length || 0, attempts);
        const network = calls.filter(call => call.args.includes('tests/ci/probe-linux-containers.sh'));
        assert.deepEqual(network.map(call => call.timeout), ['builder', 'image'].includes(failure) ? [] : [120000]);
        assert.equal(report.passed, !failure);
        assert.equal(fakeProcess.exitCode, failure ? 1 : 0);
    });
}
