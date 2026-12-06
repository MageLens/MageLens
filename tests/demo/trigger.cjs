// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

// Decides whether a demo-reports workflow run prepares the four demo reports.
// Pull requests to main always prepare them; other pull requests only with
// the run-ci label. Other events come from the publishing workflow call.
const fs = require('node:fs');

const LABEL = 'run-ci';

function decide(eventName, event) {
    if (eventName !== 'pull_request') return {run: true, reason: `${eventName} event`};
    const base = event.pull_request.base.ref;
    const labelled = event.pull_request.labels.some(label => label.name === LABEL);
    if (event.action === 'labeled') {
        return event.label.name === LABEL
            ? {run: true, reason: `${LABEL} was added`}
            : {run: false, reason: `the added label ${event.label.name} is not ${LABEL}`};
    }
    if (event.action === 'edited' && !event.changes?.base) {
        return {run: false, reason: 'the edit did not change the base branch'};
    }
    if (!['opened', 'reopened', 'synchronize', 'edited'].includes(event.action)) {
        return {run: false, reason: `pull request action ${event.action}`};
    }
    if (base === 'main') return {run: true, reason: 'the pull request targets main'};
    return labelled
        ? {run: true, reason: `the pull request to ${base} has ${LABEL}`}
        : {run: false, reason: `the pull request to ${base} has no ${LABEL} label`};
}

if (require.main === module) {
    const event = JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
    const {run, reason} = decide(process.env.GITHUB_EVENT_NAME, event);
    console.log(`${run ? 'Preparing' : 'Skipping'} demo reports: ${reason}.`);
    fs.appendFileSync(process.env.GITHUB_OUTPUT, `run=${run}\n`);
}

module.exports = {decide};
