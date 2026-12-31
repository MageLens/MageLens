// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

// A single selected spec in the runner's wire format. Override individual
// fields after building the report to exercise inconsistent evidence.
function browserReport(run, runner, statuses = ['passed']) {
    const count = status => statuses.filter(value => value === status).length;
    return {
        schema: 1, run, runner,
        status: runner === 'cypress' ? 'finished' : count('failed') ? 'failed' : 'passed',
        specs: runner === 'cypress' ? [{path: 'shop.js', tests: statuses.length}] : ['shop.js'],
        tests: statuses.map((status, index) => ({title: 'test ' + index, status})),
        totalTests: statuses.length, totalPassed: count('passed'), totalFailed: count('failed'),
        totalSkipped: count('skipped'), totalPending: count('pending')
    };
}

module.exports = {browserReport};
