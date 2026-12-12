// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const fs = require('node:fs');
const path = require('node:path');
const {readReports} = require('./reports.cjs');

const [directory, output, commit, attempt, matrixResult] = process.argv.slice(2);
const reports = readReports(directory, commit, attempt, matrixResult);

for (const [name, {source}] of reports) {
    fs.cpSync(source, path.join(output, name), {recursive: true, errorOnExist: true, force: false});
}
const cases = [...reports.keys()];
fs.writeFileSync(path.join(output, 'publication.json'), JSON.stringify({commit, cases, matrixResult}, null, 2) + '\n');
const links = cases.map(name => `<li><a href="${name}/index.html">${name} coverage report</a> · <a href="${name}/demo-result.json">test result</a></li>`);
fs.writeFileSync(path.join(output, 'index.html'), `<!doctype html>
<html lang="en"><meta charset="utf-8"><title>MageLens demo reports</title>
<h1>MageLens demo reports</h1>
<p>Commit <code>${commit}</code></p>
${matrixResult === 'failure' ? '<p>One or more demo jobs failed. Reports shown passed coverage validation.</p>\n' : ''}<ul>${links.join('\n')}</ul>
</html>\n`);
