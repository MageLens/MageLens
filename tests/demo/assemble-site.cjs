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

const themes = {luma: 'Luma', hyva: 'Hyvä CSP'};
const runners = {cypress: 'Cypress', playwright: 'Playwright'};
const sections = Object.entries(themes).flatMap(([theme, heading]) => {
    const links = [...reports].filter(([, {result}]) => result.theme === theme)
        .map(([name, {result}]) => `<a href="${name}/index.html">${runners[result.runner]}</a>`);
    return links.length ? [`<section>
<h2>${heading}</h2>
<nav aria-label="Demo coverage reports for Mage-OS on ${heading}">
${links.join('\n')}
</nav>
</section>`] : [];
});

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
a { display: flex; justify-content: space-between; padding: 0.75rem; border: 1px solid var(--border); border-radius: var(--radius); }
a::after { content: "→"; }
a:hover, a:focus-visible { background: var(--coverage-breadcrumbs); }
</style>
</head>
<body>
<main>
<h1>MageLens demo coverage reports</h1>
${matrixResult === 'failure' ? '<p>One or more demo jobs failed. Reports shown passed coverage validation.</p>\n' : ''}${sections.join('\n')}
</main>
</body>
</html>\n`);
