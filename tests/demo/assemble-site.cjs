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

const themes = {luma: 'Luma', hyva: 'Hyvä'};
const runners = {cypress: 'Cypress', playwright: 'Playwright'};
const groups = [];
for (const [theme, label] of Object.entries(themes)) {
    const links = [];
    for (const [name, {result}] of reports) {
        if (result.theme !== theme) continue;
        const runner = runners[result.runner];
        links.push(`<a href="${name}/index.html" aria-label="${runner} for ${label}">${runner}</a>`);
    }
    if (links.length) {
        groups.push(`<section aria-labelledby="${theme}">
<h2 id="${theme}">${label}</h2>
${links.join('\n')}
</section>`);
    }
}

// Every report ships the same stylesheet, even when only part of the matrix is available.
fs.writeFileSync(path.join(output, 'index.html'), `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>MageLens demo coverage reports</title>
<link rel="stylesheet" href="${cases[0]}/report.css">
<style>
main { max-width: 48rem; margin-inline: auto; }
nav { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 18rem), 1fr)); gap: 1rem; align-items: start; }
section { border: 1px solid var(--border); border-radius: var(--radius); }
h2 { padding: 0.75rem; background: var(--surface); border-radius: var(--radius) var(--radius) 0 0; }
a { display: flex; justify-content: space-between; padding: 0.75rem; border-top: 1px solid var(--border); }
a::after { content: "→"; }
a:hover, a:focus-visible { background: var(--coverage-breadcrumbs); }
</style>
</head>
<body>
<main>
<h1>MageLens demo coverage reports</h1>
${matrixResult === 'failure' ? '<p>One or more demo jobs failed. Reports shown passed coverage validation.</p>\n' : ''}<nav aria-label="Demo coverage reports">
${groups.join('\n')}
</nav>
</main>
</body>
</html>\n`);
