// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const fs = require('node:fs');

function decide(eventName, event) {
    // The Pages publisher calls this workflow for the commit pushed to main.
    if (eventName === 'push' && event.ref === 'refs/heads/main') {
        return {run: true, reason: 'publishing from main'};
    }
    if (eventName === 'push' && event.ref.startsWith('refs/heads/demo-qualification/')) {
        return {run: true, reason: 'qualifying a pinned demo combination'};
    }
    if (eventName !== 'pull_request') return {run: false, reason: `${eventName} event`};
    const base = event.pull_request.base.ref;
    if (base !== 'main') return {run: false, reason: `the pull request targets ${base}`};
    if (event.action === 'edited' && !event.changes?.base?.ref) {
        return {run: false, reason: 'the edit did not change the base branch'};
    }
    if (!['opened', 'reopened', 'synchronize', 'edited'].includes(event.action)) {
        return {run: false, reason: `pull request action ${event.action}`};
    }
    return {run: true, reason: 'the pull request targets main'};
}

if (require.main === module) {
    const event = JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
    const {run, reason} = decide(process.env.GITHUB_EVENT_NAME, event);
    console.log(`${run ? 'Preparing' : 'Skipping'} demo reports: ${reason}.`);
    fs.appendFileSync(process.env.GITHUB_OUTPUT, `run=${run}\n`);
}

module.exports = {decide};
