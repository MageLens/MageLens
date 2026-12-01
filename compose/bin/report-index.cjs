// Copyright (c)  MageLens
// SPDX-License-Identifier: Elastic-2.0
// License: see LICENSE in the repository root.

const fs = require('node:fs');
const path = require('node:path');
const {escapeHtml, metric, render, writePage, writeStyles} = require('@magelens/core/shared-coverage/v1');
const {coverageHeadings, headings} = require('./report-views/collectors.cjs');
const {writeAttemptPages} = require('./report-views/attempts.cjs');
const {directoryView, writeLanguagePages} = require('./combined-report/index.cjs');
const {createSourceReader} = require('./share-report-source.cjs');
const localTemplate = require('./report-views/template.cjs');

function templateLimitations(templates) {
    return {
        directives: templates.templates.flatMap(entry => (entry.unsupportedDirectives || []).map(reason => ({path: entry.path, reason}))),
        scripts: templates.scripts?.unsupported || [],
        generated: templates.scripts?.generated || []
    };
}

function languageView({metrics, php, js, templates, xml}, pages) {
    const presence = templates.records
        ? `DOM presence: ${templates.summary.covered}/${templates.summary.eligible} templates (${templates.summary.percent}%).`
        : 'No DOM observations were collected.';
    const reports = [
        ['php', php, 'Executable PHP lines from HTTP requests and Magento CLI commands.'],
        ['js', js.total.statements, 'Whole .js files executed in the browser. JavaScript uses statements so that minified bundles are measured accurately.'],
        ['templates', templates.lines, `HTML/PHTML bindings and inline script execution. ${presence}`],
        ['xml', xml, 'Observed configuration and layout XML effects. Unmeasured lines are outside the percentage.']
    ];
    const rows = reports.map(([key, {covered, total}, note]) => ({
        heading: {label: metrics[key].label, href: pages[key], note},
        cells: [{metric: metric(covered, total, metrics[key].percent)}, {text: total - covered}]
    }));
    const links = [];
    if (fs.existsSync('coverage/javascript-summary.json')) links.push(
        {label: 'Application JavaScript', href: 'js-application/index.html'}, {label: 'Bundled JavaScript libraries', href: 'js-libraries/index.html'},
        {label: 'JavaScript group totals', href: 'javascript-summary.json'}, {label: 'JavaScript scope and exclusions', href: 'javascript-scope.json'});
    const notes = [];
    const gaps = templateLimitations(templates);
    if (Object.values(gaps).some(items => items.length)) {
        notes.push(`Template measurement is partial. ${gaps.directives.length} unsupported directives, ${gaps.scripts.length} unsupported scripts and ${gaps.generated.length} unmapped PHP outputs are outside complete measurement.`);
        links.push({label: 'Template measurement details', href: 'templates/coverage-summary.json'});
    }
    return render('table', {label: 'Coverage by language', headings: [...coverageHeadings(['Coverage']), {label: 'Uncovered'}], rows}) +
        render('overview', {notes, links});
}

function auditView(htmlValidation) {
    const {audits, pages, errors, warnings, notValidated} = htmlValidation;
    const row = audits ? {
        heading: {label: 'HTML validation', href: 'html-validation/index.html', note: 'HTML source captured by tests that called mageLensValidateHtml.'},
        cells: [{text: `${audits} audits · ${pages} pages`},
            {text: `${errors} errors · ${warnings} warnings${notValidated ? ` · ${notValidated} not validated` : ''}`}]
    } : {
        heading: {label: 'HTML validation'},
        cells: [{text: 'Not run', note: 'No test called mageLensValidateHtml, so no page was audited.'}, {text: '—'}]
    };
    return render('table', {label: 'Reports', headings: headings(['Reports', 'Audited', 'Findings']), rows: [row]});
}

function writeIndex({run, generatedAt, metrics, php, js, templates, xml, outcomes, htmlValidation, combined, files}) {
    const directory = 'coverage';
    const runner = run.runner === 'playwright' ? 'Playwright' : 'Cypress';
    const suites = Object.entries(outcomes).map(([key, outcome]) => ({...outcome,
        name: key === 'cli' ? 'CLI' : runner, executed: outcome.passed + outcome.failed,
        failedTests: outcome.failedTests.length ? {titles: outcome.failedTests} : null})).filter(suite => suite.executed);
    const readSource = createSourceReader(process.cwd(), directory);
    const languagePages = writeLanguagePages(combined.files, readSource, directory);
    const sections = [
        {id: 'by-language', title: 'By language', active: true, content: languageView({metrics, php, js, templates, xml}, languagePages) + auditView(htmlValidation)},
        {id: 'by-directory', title: 'By directory', content: directoryView(files.directories, files.files, {embedded: true})},
        {id: 'by-test', title: 'By test', content: writeAttemptPages(run, directory, combined.files, readSource)}
    ];
    writeStyles(directory);
    fs.copyFileSync(path.join(__dirname, 'report-views', 'overview.js'), path.join(directory, 'overview.js'));
    writePage(directory, 'index.html', {
        title: 'MageLens coverage report',
        body: localTemplate('results', {sections, suites}),
        scripts: ['overview.js', 'combined/tree.js'],
        footer: localTemplate('index-footer', {run: run.id, generatedAt})
    });
}

module.exports = {writeIndex, templateLimitations, escapeHtml};
