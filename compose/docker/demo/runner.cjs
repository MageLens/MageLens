// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const net = require('node:net');

// Cypress tasks and Playwright workers run in child processes. Each request
// gets one connection to the suite's private socket in the runner container.
function prepare(journey) {
    return new Promise((resolve, reject) => {
        const client = net.createConnection(process.env.MAGELENS_DEMO_SOCKET);
        let response = '';
        client.on('error', reject);
        client.setEncoding('utf8').on('data', chunk => { response += chunk; });
        client.on('end', () => {
            if (!response || response === 'null') return reject(new Error(`SampleTests setup failed for ${journey}`));
            try { resolve(JSON.parse(response)); }
            catch { reject(new Error('Invalid SampleTests response')); }
        });
        client.end(journey);
    });
}
module.exports = {prepare};

if (require.main === module) {
    const {childExitCode} = require('@magelens/core/coverage-command/v1');
    const {spawn} = require('node:child_process');
    const {randomUUID} = require('node:crypto');
    const {createInterface} = require('node:readline');
    const socket = '/tmp/' + randomUUID() + '.sock';
    const pending = [];
    const responses = createInterface({input: process.stdin});
    responses.on('line', line => pending.shift().end(line));
    const server = net.createServer({allowHalfOpen: true}, client => {
        let journey = '';
        client.setEncoding('utf8').on('data', chunk => { journey += chunk; });
        client.on('error', () => client.destroy());
        client.on('end', () => {
            if (!/^[a-zA-Z]+$/.test(journey)) return client.destroy();
            pending.push(client);
            process.stdout.write(journey + '\n');
        });
    });
    server.listen(socket, () => {
        const suite = spawn(process.execPath, process.argv.slice(2), {
            env: {...process.env, MAGELENS_DEMO_SOCKET: socket},
            stdio: ['ignore', 2, 2]
        });
        suite.on('exit', (status, signal) => {
            process.exitCode = childExitCode(status, signal);
            server.close();
            responses.close();
        });
    });
}
