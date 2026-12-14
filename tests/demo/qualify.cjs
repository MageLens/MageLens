// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const {readReports} = require('./reports.cjs');

const [directory, output, commit, run, attempt] = process.argv.slice(2);
assert.match(run, /^[1-9][0-9]*$/);
const reports = [...readReports(directory, commit, attempt, 'success').values()];
const manifest = {
    ...reports[0].result.revisions,
    qualification: {
        run,
        attempt: Number(attempt),
        cases: reports.map(({result: {theme, runner, browser, tests}}) => ({theme, runner, browser, passed: tests.length}))
    }
};
fs.writeFileSync(output, JSON.stringify(manifest, null, 2) + '\n');
