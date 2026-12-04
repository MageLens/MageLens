// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const [directory, output, commit, attempt] = process.argv.slice(2);
assert.match(commit, /^[a-f0-9]{40}$/);
const cases = [];
for (const theme of ['luma', 'hyva']) {
    for (const runner of ['cypress', 'playwright']) {
        const name = `${theme}-${runner}`;
        const source = path.join(directory, `demo-report-${name}-attempt-${attempt}`);
        if (!fs.existsSync(path.join(source, 'index.html'))) continue;
        const result = JSON.parse(fs.readFileSync(path.join(source, 'demo-result.json'), 'utf8'));
        const summary = JSON.parse(fs.readFileSync(path.join(source, 'summary.json'), 'utf8'));
        assert.equal(result.commit, commit);
        assert.equal(result.theme, theme);
        assert.equal(result.runner, runner);
        assert.equal(result.run, summary.run);
        fs.cpSync(source, path.join(output, name), {recursive: true, errorOnExist: true, force: false});
        cases.push(name);
    }
}
assert.ok(cases.length, 'No validated demo reports are available for this commit and attempt');
const links = cases.map(name => `<li><a href="${name}/index.html">${name} coverage report</a> · <a href="${name}/demo-result.json">test result</a></li>`);
fs.writeFileSync(path.join(output, 'index.html'), `<!doctype html>
<html lang="en"><meta charset="utf-8"><title>MageLens demo reports</title>
<h1>MageLens demo reports</h1>
<p>Commit <code>${commit}</code></p>
<ul>${links.join('\n')}</ul>
</html>\n`);
