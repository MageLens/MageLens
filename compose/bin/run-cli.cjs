// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const fs = require('node:fs');
const {promisify} = require('node:util');
const {createInterface} = require('node:readline');
const {runCli} = require('@magelens/core/coverage-command/v1');
const {discover, files} = require('./project.cjs');
const suite = require('../cli/support.cjs');
const {projectPath, startAttempt, finishAttempt} = require('./test-attempts.cjs');

function cliSpecs() {
    const {modules, roots} = discover();
    const specRoots = [...modules.map(module => module.root), ...roots.filter(root => root.startsWith('vendor/'))];
    return ['cli/e2e', ...specRoots.map(root => `src/${root}/Test/Cli`)]
        .filter(directory => fs.existsSync(directory))
        .flatMap(directory => files(directory).filter(file => file.endsWith('.test.cjs')));
}

// Host pipes carry one tool-prefixed request and one PHP response per command.
function openRelay(onError) {
    const input = createInterface({input: process.stdin, terminal: false});
    const responses = input[Symbol.asyncIterator]();
    process.stdout.on('error', onError);
    async function receive() {
        const {value, done} = await responses.next();
        if (done) throw new Error('The PHP command relay disconnected');
        return value;
    }
    return {
        async exchange(request) {
            await send(request.tool + '\t' + JSON.stringify(request) + '\n');
            return receive();
        },
        async close() {
            try {
                await send('\n');
                if (await receive() !== 'complete') throw new Error('Unexpected PHP command relay response');
            } finally {
                input.close();
            }
        }
    };
}

// Keep stdout for the relay. Spec and test diagnostics go to the terminal.
const send = promisify(process.stdout.write.bind(process.stdout));
if (require.main === module) {
    process.stdout.write = process.stderr.write.bind(process.stderr);
    runCli({suite, specs: cliSpecs, openRelay, projectPath, startAttempt, finishAttempt});
}
