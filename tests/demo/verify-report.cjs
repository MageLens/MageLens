// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const [coverage, output, runner, theme, commit] = process.argv.slice(2);
const read = file => JSON.parse(fs.readFileSync(path.join(coverage, file), 'utf8'));
const run = read('run.json');
const report = read('.site/summary.json');
const results = read(`${runner}-results.json`);
assert.equal(run.runner, runner);
assert.equal(report.run, run.id, 'The published report must belong to this run');
assert.equal(results.run, run.id, 'The browser results must belong to this run');

const lines = read('php/line-coverage.json');
const controllers = ['Post/View.php', 'Category/View.php'].map(file => {
    const filename = `app/code/Magefan/Blog/Controller/${file}`;
    const counters = Object.values(lines[filename] ?? {});
    return {file: filename, covered: counters.filter(count => count === 1).length, total: counters.length};
});
const covered = controllers.reduce((sum, item) => sum + item.covered, 0);
const total = controllers.reduce((sum, item) => sum + item.total, 0);
const percent = total ? (100 * covered / total).toFixed(2) : null;

fs.writeFileSync(path.join(output, 'demo-result.json'), JSON.stringify({
    commit, theme, runner, run: run.id, browser: results.browser,
    tests: results.tests, coverage: {covered, total, percent, controllers}
}, null, 2) + '\n');

console.log(`${theme}/${runner}: ${results.totalPassed}/2 tests passed, ${covered}/${total} targeted PHP lines (${percent ?? 'unmeasured'}%).`);
assert.deepEqual(results.tests.map(test => test.title).sort(), [
    'filters category articles and keeps unpublished content private',
    'lets a reader open a published article from the blog'
]);
assert.equal(results.totalTests, 2);
assert.ok(results.tests.every(test => test.status === 'passed'), 'Both demo journeys must pass');
assert.ok(controllers.every(item => item.total > 0), 'Both targeted storefront controllers must have line coverage');
assert.ok(covered * 100 >= 75 * total, 'Magefan Blog post and category controllers must reach 75% combined PHP line coverage');
