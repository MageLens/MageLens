// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const fs = require('node:fs');
const {execFileSync} = require('node:child_process');

function decide(eventName, event, releaseSha, hasDemoChange = () => false) {
    if (eventName === 'workflow_dispatch' && releaseSha) {
        return {run: true, reason: 'publishing a MageLens prerelease'};
    }
    if (eventName !== 'pull_request') return {run: false, reason: `${eventName} event`};
    if (event.action === 'edited' && !event.changes?.base?.ref) {
        return {run: false, reason: 'the edit did not change the base branch'};
    }
    if (!['opened', 'reopened', 'synchronize', 'edited'].includes(event.action)) {
        return {run: false, reason: `pull request action ${event.action}`};
    }
    const base = event.pull_request.base.ref;
    if (base === 'main') return {run: true, reason: 'the pull request targets main'};
    if (base === 'release/next' && hasDemoChange()) {
        return {run: true, reason: 'the pull request updates the demo pins or installer'};
    }
    return {run: false, reason: `the pull request targets ${base} without a qualifying change`};
}

if (require.main === module) {
    const event = JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
    const {run, reason} = decide(process.env.GITHUB_EVENT_NAME, event, process.env.DEMO_RELEASE_SHA, () =>
        Boolean(execFileSync('git', ['diff', '--name-only', 'HEAD^1', 'HEAD', '--', 'compose/docker/demo.lock.json', 'compose/bin/install-demo'],
            {encoding: 'utf8'}).trim()));
    console.log(`${run ? 'Preparing' : 'Skipping'} demo reports: ${reason}.`);
    fs.appendFileSync(process.env.GITHUB_OUTPUT, `run=${run}\n`);
}

module.exports = {decide};
